import { runtimeRoot } from "../../helpers/runtimeRoot.js";
import { join } from "path";
import { randomUUID } from "node:crypto";
import logger, { createSessionLogger } from "../../helpers/logger.js";
import { processAttachments } from "../../handlers/attachments/index.js";
import { imageTokenEstimate } from "../../helpers/imageTokens.js";
import { machineCapacityPct, isLocalProvider, isSubscriptionProvider } from "../../providers/index.js";
import { storeBackend } from "../../../db/storeShared.js";
import {
  init as initSessions,
  createSession,
  setSessionTitle,
  finaliseSession,
  archiveMessages,
  appendSummary,
  sessionScratchDir,
  updateSessionModel,
  getSession,
} from "../../helpers/sessions.js";
import { makeWsEmitter } from "../wsEmitter.js";
import { makeSinkEmitter } from "../sinkEmitter.js";
import { createRagStore } from "../../context/ragStore.js";
import { generateEmbedding } from "../../helpers/embeddings.js";
import { runWithPaths, setAllowlist, getAllowlist, getUserPaths } from "../../routes/paths.js";
import { buildWorkspaceDirective } from "../../helpers/workspaceDirective.js";
import { runRoundTable } from "../../workers/roundtable.js";
import { parseSlashSkill } from "../../workers/skills.js";
import { getPricing } from "../../pricing.js";
import { onModelStatus, currentModelStatus } from "../../helpers/modelPreload.js";
import { isSummarizeIntent, needsHistoryChoice, normalizeMessages } from "./ws/helpers.js";
import { sendMemories, sendSelfMemories, sendPendingInterrupts, handleDeleteMemory } from "./ws/memories.js";
import { handleSaveSuggestions, handleSaveWorkflow } from "./ws/suggestions.js";
import { handleConfirmAction, handleInterruptDecision, handleSandboxNetAnswer } from "./ws/interrupts.js";
import { handleHandoff } from "./ws/handoff.js";
import { handleBranchConversation, handleRestoreSession, handleResumeSession } from "./ws/session.js";
import { askHistoryChoice, handleSwitchModel } from "./ws/switchModel.js";
import { handleSummarize, handleSaveSummary, handleDiscussStart } from "./ws/summarize.js";
import { thinkingControl } from "../../providers/thinking-control.js";
import { createTurnLock } from "./ws/turnLock.js";
import { confirmedActionNote } from "../../agent/confirm-continue.js";
import { keepsProviderSession } from "../../agent/provider-session.js";
import { tagLastAssistant } from "../../agent/forwarded-turn.js";
import { parseClientFrame } from "./ws/schema.js";

function providerPayloadFor(agent, noTools, store) {
  const { name, model, contextWindow } = agent.provider;
  const local = isLocalProvider(name);
  return {
    name,
    model,
    db:            storeBackend(store),
    thinks:        agent.THINKS,
    thinking:      thinkingControl(agent.provider, agent.THINKS),
    contextWindow,
    contextCapacityPct: local ? machineCapacityPct(model) : null,
    costRates:     costRatesFor(model),
    imageTokens:   imageTokenEstimate(name),
    toolEligible:  !noTools,
    local,
    subscription:  isSubscriptionProvider(name),
  };
}

/**
 * The four rates the browser needs to price a turn, or `null` when the model is
 * not on the price sheet. Written once and used by BOTH announces — the connect
 * one and the mid-session provider switch — because a switch that announced a
 * different shape from the connect would leave the UI pricing the new provider's
 * tokens with whatever it happened to keep from the old one.
 *
 * `cacheRead`/`cacheWrite` are per-model and nullable: a provider that charges no
 * separate cache rate publishes none. On a long Anthropic conversation nearly all
 * input is a cache read billed at a tenth of the input rate, so sending only
 * `in`/`out` overstated the running estimate several times over.
 */
function costRatesFor(model) {
  const p = getPricing(model);
  return p ? { in: p.in, out: p.out, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite } : null;
}

function turnCostFor(agent, noTools, store) {
  const { model, costRates, local, subscription } = providerPayloadFor(agent, noTools, store);
  return { model, costRates, local, subscription };
}

/**
 * Factory that returns a WebSocket "connection" handler.
 * Keeps all per-connection state (messages, turnLock, initialized flag)
 * local to the closure — nothing leaks between connections.
 *
 * Usage in server.js:
 *   wss.on("connection", makeWsHandler({ agent, roundtable, store, varRoot }));
 *
 * @param {object} opts
 * @param {object}      opts.agent              - Main chat agent (single-turn chat).
 * @param {object|null} [opts.roundtable]        - Lazy round-table agent manager.
 * @param {object}      opts.store              - DB store instance from getStore()
 * @param {string}      [opts.varRoot]          - Root for runtime var/ data (sessions, logs, scratch, uploads).
 *                                                Defaults to process.cwd() so it matches the path-guard floor
 *                                                (lib/routes/paths.js BASE_DIR) and the SQLite default — the
 *                                                system prompt must never advertise a scratch workspace the
 *                                                allowlist forbids (issue #282).
 *
 * Handlers for the more peripheral message types (handoff, branch/resume,
 * summarize/discuss, suggestions, interrupts, memory broadcasts) live in
 * ./ws/*.js and take their connection state as explicit parameters rather
 * than closing over it. The turn-interruption mutex itself (abortController,
 * activeTurn, activeChatTurn) is extracted into ./ws/turnLock.js
 * (createTurnLock()) — a stateful factory rather than the "return deltas"
 * convention the other ws/*.js modules use, since its whole purpose is
 * holding state across separate later ws.on("message", ...) invocations.
 * `init`, the message router, and `handleChat`'s business logic stay here —
 * this remains the highest-risk, most timing-sensitive part of this file.
 */
export function makeWsHandler({ agent, roundtable = null, store, varRoot = runtimeRoot(), isShuttingDown = () => false, onPathsChanged = async () => {} }) {
  initSessions(varRoot);

  const {
    callTool,
    clearDocSessionCache,
    sandboxDecision,
    sandboxNetworkAnswer,
    runAgentLoop: baseRunAgentLoop,
    handleRememberIntent,
    buildGreeting,
    NO_TOOLS,
    getStartupBreakdown,
    resetProviderSession,
  } = agent;
  // Read provider live from agent so it reflects any runtime setProvider() call.
  const provider = () => agent.provider;
  const providerPayload = () => providerPayloadFor(agent, NO_TOOLS, store);

  return function onConnection(ws) {
    try {
    // ── Per-connection state ────────────────────────────────────────────────────
    const messages = [];
    const msgAttachments = new WeakMap(); // message object → attachment meta[]
    let initialized = false;
    // Owns the turn-interruption mutex (abortController/activeTurn/
    // activeChatTurn) — see ./ws/turnLock.js for the identity-guard
    // semantics that let an incoming chat interrupt an in-flight turn and
    // wait for it to fully settle before starting its own, so the shared
    // messages[] is never mutated by two turns at once.
    const turnLock = createTurnLock();
    const decidedTokens = new Set();
    // Separate from turnLock: the prompt-cache warm-up is a background,
    // non-user-visible request. It must be abortable the instant a real chat
    // message arrives (llama-server runs parallel=1), but it must NOT be
    // folded into the turn lock — its truthiness must never drive the "was a
    // real turn interrupted" flag on the next chat message, and a warm-up is
    // never a real turn.
    let warmupAbortController = null;
    let socketClosed = false;
    let titleSet = false;
    // True once `messages[0]` is a synthetic resume/branch context note rather
    // than the user's real first turn — set by handleBranchConversation /
    // handleResumeSession when they reseed `messages`, and threaded into every
    // finaliseSession call so it (and isMeaningful/deriveTitle) know whether to
    // drop that entry. A fresh connection's messages[0] is always real: the
    // greeting is deliberately never pushed into `messages` (see init() below).
    let firstMessageSynthetic = false;
    // True once any message in this session carried file attachments.
    // Survives summarization (which clears messages[]) so finaliseSession
    // can preserve uploaded files even after context compression.
    let sessionHadAttachments = false;
    // Discuss-flow summaries. `lastDiscussSummary` is the candidate produced by
    // discuss_start (awaiting the user's Use/Skip choice); `pendingDiscussionSummary`
    // is the confirmed one, consumed once on the next round-table turn.
    let lastDiscussSummary = null;
    let pendingDiscussionSummary = null;
    let unsavedSummary = null;
    let chatModel = currentModel();
    let switchingHere = false;
    // User's interface language. Updated by `init` and `set_lang` messages.
    // Threaded into every runAgentLoop() call so the system prompt instructs
    // the model to reply in this language.
    let currentLang = "en";
    let fromTerminal = false;
    let ragStore = createRagStore();
    let restoredContext = null;
    let sessionId = createSession({ model: provider().model, provider: provider().name, source: "web" });
    let providerSessionSourceId = sessionId;
    // The doc_batch dedup cache's namespace — deliberately NOT `sessionId`.
    // `sessionId` names a PERSISTED conversation, which two different
    // WebSocket connections can share (two tabs resuming/branching to the
    // same saved session). The dedup cache instead must scope to what THIS
    // connection's live model context has actually seen — its own
    // `messages` array, never shared with another socket even when both
    // point at the same persisted session. Keying by `sessionId` let socket
    // A's real read populate a cache socket B would then hit for the same
    // document, handing B an "already read" pointer for text B's own model
    // never received (llamacpp-multiturn-latency.md Step 3, round 6, P1).
    // Fixed once, at connection open, and never reassigned — unlike
    // `sessionId`, which branch_conversation/resume_session do reassign.
    const docSessionId = randomUUID();
    function switchSessionId(newId) {
      sessionId = newId;
      scratchDir = sessionScratchDir(sessionId);
      try { sessionLogger.close(); } catch { /* best-effort */ }
      sessionLogger = createSessionLogger(sessionId, join(varRoot, "var/logs"));
    }
    function indexTurns(turns) {
      ragStore.index(turns, generateEmbedding).catch(err => logger.warn("[ws] ragStore.index failed:", err.message));
    }
    function realMessages() {
      return firstMessageSynthetic ? messages.slice(1) : [...messages];
    }
    function openLookup(id) {
      ragStore.close();
      ragStore = createRagStore();
      const session = getSession(id);
      if (session && !needsHistoryChoice(session.messages, session.provider, provider().name)) indexTurns(session.messages);
    }
    async function startNewChat() {
      finaliseSession(sessionId, messages, msgAttachments, sessionHadAttachments, { firstMessageSynthetic });
      messages.length = 0;
      ragStore.close();
      ragStore = createRagStore();
      restoredContext = null;
      lastDiscussSummary = null;
      pendingDiscussionSummary = null;
      unsavedSummary = null;
      titleSet = false;
      firstMessageSynthetic = false;
      sessionHadAttachments = false;
      switchSessionId(createSession({ model: provider().model, provider: provider().name, source: "web" }));
      providerSessionSourceId = sessionId;
      await clearDocSessionCache?.(docSessionId);
      send("session_created", { id: sessionId });
    }
    const runAgentLoop = (messages, emitter, opts = {}, getAbort, setAbort) =>
      baseRunAgentLoop(
        messages,
        emitter,
        {
          ...opts,
          docSessionId,
          ...(fromTerminal ? { terminal: true } : {}),
          ...(keepsProviderSession(provider()) ? { aperioSessionId: providerSessionSourceId } : {}),
          ...(provider().name === "llamacpp" ? { llamaLogSessionId: sessionId } : {}),
        },
        getAbort,
        setAbort,
      );
    // `let`, not `const`: switchSessionId() rebinds all of these to the newly
    // applied persisted session id on branch/resume (round 10, P1). The chat
    // path reads them live per message, so a rebind takes effect immediately.
    let sessionLogger = createSessionLogger(sessionId, join(varRoot, "var/logs"));
    let scratchDir = sessionScratchDir(sessionId);

    const emitter = makeWsEmitter(ws);

    // ── Announce connection ─────────────────────────────────────────────────────
    send("status", { text: "connected" });
    send("provider", {
      ...providerPayload(),
      roundtableAvailable: roundtable?.roundtableAvailable === true,
      roundtableReason: roundtable?.roundtableAvailable ? null : roundtable?.roundtableUnavailableReason,
      agents: roundtable?.roundtableAvailable
        ? roundtable.agentDescriptors
        : [{ id: "primary", persona: agent.persona ?? null, name: provider().name, model: provider().model }],
    });
    send("session_created", { id: sessionId });
    sendPendingInterrupts({ store, send }).catch(err => {
      logger.warn("[ws] send pending interrupts failed:", err.message);
    });

    // App-wide model_status (boot preload, helpers/modelPreload.js): a browser
    // opened while the main model is still downloading/loading must show that
    // wait, not a ready-looking chat. Replay the latest status immediately,
    // then forward live updates until the socket closes.
    const bootStatus = currentModelStatus();
    if (bootStatus) send("model_status", bootStatus);
    const offProviderChange = agent.onProviderChange?.(() => {
      if (switchingHere) return;
      try {
        announceModel();
        askPendingChoice();
      } catch (err) {
        logger.warn(`[ws] could not announce the new model: ${err.message}`);
      }
    });
    const offModelStatus = onModelStatus(payload => {
      try { send("model_status", payload); } catch { /* socket gone */ }
    });

    // ── Initialisation (runs once on first "init" message) ─────────────────────
    async function init() {
      await sendMemories({ store, send, sessionLogger });

      const { staticGreeting } = await buildGreeting(currentLang);
      // Per-component startup cost so the banner can explain the total instead of
      // showing one opaque number. getStartupBreakdown already reflects the memory
      // pointer (cloud-capable models only; 0 for local/weak models), so the client
      // can render the banner immediately at startup from these estimates.
      try {
        send("startup_breakdown", getStartupBreakdown());
      } catch { /* non-fatal */ }
      // The greeting is always a static localized line — instant, zero provider
      // cost (prompt-cache hygiene). It is deliberately NOT seeded into
      // `messages` — leaving history empty means the first real user turn is
      // the first message the model sees. (memCtx is still persisted on the
      // agent by buildGreeting, so the preview is carried.)
      send("stream_end", { text: staticGreeting });
      await sendMemories({ store, send, sessionLogger });

      agent.warmCache(currentLang, () => warmupAbortController, (c) => { warmupAbortController = c; })
        .catch(err => logger.warn(`[ws] cache warm-up failed: ${err.message}`))
        .finally(() => { warmupAbortController = null; });
    }

    // ── Session close ───────────────────────────────────────────────────────────
    ws.on("close", () => {
      // A socket can close while a provider fetch is still streaming. Abort it
      // before shutdown tears down llama-server; otherwise undici reports the
      // engine socket disappearing as `TypeError: terminated`.
      socketClosed = true;
      ragStore.close();
      offModelStatus();
      offProviderChange?.();
      turnLock.abortForClose();
      if (warmupAbortController) {
        try { warmupAbortController.abort(); } catch { /* best-effort */ }
        warmupAbortController = null;
      }
      // Uploaded files are kept on disk until the session is pruned or deleted.
      // onShutdown: this close may be the server terminating the socket during
      // Ctrl+C rather than the user closing their tab — in that case the session
      // was interrupted, so finaliseSession must keep it instead of judging it
      // trivial and deleting mid-conversation work.
      try { finaliseSession(sessionId, messages, msgAttachments, sessionHadAttachments, { onShutdown: isShuttingDown(), firstMessageSynthetic }); } catch (err) {
        logger.error("[ws] finaliseSession error:", err.message);
      }
      // Release this CONNECTION's doc_batch dedup cache (keyed by the fixed
      // `docSessionId`, not the persisted `sessionId` — see its declaration
      // above). Any PRIOR conversation this socket branched/resumed away
      // from already had its share of this same cache cleared by
      // switchSessionId() at the moment of the switch, not deferred to here
      // (llamacpp-multiturn-latency.md Step 3 review, round 5, P2). This
      // lives inside the MCP child process (lib/docgraph/retrieval.js's
      // sessionReadFacts, reached via mcp/index.js's custom
      // "aperio/clearDocSessionCache" method) — a real round trip is
      // required; a same-process call from finaliseSession above would
      // silently do nothing (round 3, P2). Fire-and-forget: the socket is
      // already gone, there is nothing to report failure to. Optional
      // chained because a stub/injected agent (e.g. e2e's injectAgent
      // fixture, which never spawns a real MCP child) has no
      // clearDocSessionCache at all; calling it unguarded crashed the
      // fixture process on every socket close (real-app e2e regression
      // found while verifying this fix).
      clearDocSessionCache?.(docSessionId);
      try { sessionLogger.close(); } catch { /* non-fatal */ }
    });

    ws.on("message", async (raw) => {
      if (ws.stillAuthorized?.() === false) return ws.terminate();
      const parsed = parseClientFrame(raw);
      if (!parsed.ok) {
        logger.warn(`[ws] frame refused: ${parsed.error.code}${parsed.error.type ? ` (${parsed.error.type})` : ""}`);
        send("error", { code: parsed.error.code, text: parsed.error.message });
        return;
      }
      await runWithPaths(getAllowlist(), getAllowlist(), scratchDir, async () => {
        let turnId = null;
        try {
          const data = parsed.msg;

          switch (data.type) {
            case "init":
              if (data.lang) currentLang = data.lang;
              fromTerminal = data.terminal === true;
              if (initialized) return;
              initialized = true;
              await turnLock.runInit(init);
              return;

            case "set_lang":
              currentLang = data.lang;
              return;

            case "set_paths": {
              await setAllowlist(data.paths, "settings panel");
              await onPathsChanged();
              send("paths_updated", { paths: getUserPaths() });
              return;
            }

            case "chat": {
              turnId = data.turnId ?? null;
              if (warmupAbortController) {
                try { warmupAbortController.abort(); } catch { }
                warmupAbortController = null;
              }
              await dispatchTurn(turnId, (turn) => {
                data.interrupted = turn.wasGenerating;
                return handleChat(data, turn);
              });
              return;
            }

            case "stop":
              turnLock.stop();
              send("stream_end", { text: "" });
              return;

            case "get_memories":
              await sendMemories({ store, send, sessionLogger });
              return;

            case "get_self_memories":
              await sendSelfMemories({ store, send, sessionLogger });
              return;

            case "delete_memory":
              await handleDeleteMemory(data.id, { callTool, send, sessionLogger });
              return;

            case "summarize":
              await dispatchTurn(null, async () => { if (!waitsForChoice()) await handleSummarize(summarizeDeps()); }, { announce: false });
              return;

            case "save_summary": {
              const summary = unsavedSummary;
              unsavedSummary = null;
              if (data.accepted && !await handleSaveSummary(summary, { callTool, send, sessionLogger, store })) unsavedSummary ??= summary;
              return;
            }

            case "discuss_start": {
              if (waitsForChoice()) return;
              const result = await handleDiscussStart({ messages, runAgentLoop, currentLang, makeSinkEmitter, send, sessionLogger });
              lastDiscussSummary = result.ok ? result.summary : null;
              return;
            }

            case "discuss_confirm":
              if (data.accepted) {
                pendingDiscussionSummary = lastDiscussSummary;
                send("discuss_staged");
              } else {
                pendingDiscussionSummary = null;
                send("discuss_declined");
              }
              return;

            case "handoff":
              await dispatchTurn(null, async () => waitsForChoice() || handleHandoff(data.focus, {
                messages, currentLang, runAgentLoop, emitter, sessionLogger, send,
                getAbort: turnLock.getAbort, setAbort: turnLock.setAbort,
              }), { announce: false });
              return;

            case "branch_conversation":
              await dispatchTurn(null, branchConversation, { announce: false });
              return;

            case "save_suggestions":
              await handleSaveSuggestions(data.items, { callTool, send, sessionLogger, store });
              return;

            case "save_workflow":
              await handleSaveWorkflow(data, { callTool, send, sessionLogger, store });
              return;

            case "sandbox_net_answer":
              await handleSandboxNetAnswer(data, { sandboxNetworkAnswer, send, sessionLogger });
              return;

            case "confirm_action":
              await runDecision(data, onFailed => handleConfirmAction(data, { store, callTool, sandboxDecision, messages, send, sessionLogger, onApplied: settingApplied, onFailed }));
              return;

            case "interrupt_decision":
              await runDecision(data, onFailed => handleInterruptDecision(data, { store, messages, send, sessionLogger, onApplied: settingApplied, onFailed }));
              return;

            case "restore_session": {
              const result = handleRestoreSession(data.id, {
                messages, sessionId, msgAttachments, sessionHadAttachments, provider, send,
              });
              if (result) {
                switchSessionId(result.sessionId);
                titleSet = result.titleSet;
                providerSessionSourceId = result.providerSessionSourceId;
                restoredContext = result.context;
                openLookup(result.sessionId);
              }
              return;
            }

            case "resume_session":
              await dispatchTurn(null, () => resumeSession(data.id), { announce: false });
              return;

            case "switch_model": {
              if (askHistoryChoice(data, { agent, messages, send, chatModel })) return;
              await dispatchTurn(null, () => switchModel(data), { announce: false });
              return;
            }
          }
        } catch (err) {
          if (socketClosed || isShuttingDown()) return;
          sessionLogger.error("ws message handler error", { err: err.message, stack: err.stack });
          logger.error("[ws] message handler error:", err);
          send("error", { text: err.message });
          if (turnId !== null) send("turn_complete", { turnId, status: "error" });
        }
      });
    });

    async function handleChat(data, turn = null) {
      const supersededWhileQueued = turn?.interrupted === true;
      if (waitsForChoice()) return;
      followModel();

      const skillList = typeof agent.getSkillList === "function" ? agent.getSkillList() : [];
      const { forcedNames, notFound, cleanedText } = parseSlashSkill(data.text || "", skillList);
      const cleanedUserText = cleanedText;

      const NAME_RE = /^[a-zA-Z][a-zA-Z0-9-]*$/;
      const oneShotNames = (Array.isArray(data.forcedSkills) ? data.forcedSkills : [])
        .filter(n => typeof n === "string" && NAME_RE.test(n))
        .slice(0, 16);

      const forcedSkills = [...new Set([...oneShotNames, ...forcedNames, ...notFound])];
      if (forcedSkills.length && !supersededWhileQueued) {
        logger.info(`[ws] forced skills — slash: [${forcedNames.join(",")}] one-shot: [${oneShotNames.join(",")}] not-found: [${notFound.join(",")}]`);
      }

      data.text = cleanedUserText;

      const contentBlocks = [{ type: "text", text: data.text }];

      if (data.interrupted && !supersededWhileQueued) {
        contentBlocks[0].text =
          "[Note: you were interrupted — the user stopped your previous response before it finished and sent this instead. " +
          "Treat the message below as the current priority; don't assume your prior answer was seen or completed.]\n\n" +
          contentBlocks[0].text;
      }

      let attachmentMeta = [];
      if (data.attachments?.length > 0) {
        const { contentBlocks: attBlocks, hint, attachmentMeta: meta } = await processAttachments(
          data.attachments,
          varRoot,
          {
            storageDir: join(scratchDir, "attachments"),
            urlBase: `/scratch/${sessionId}/attachments`,
          }
        );

        contentBlocks.push(...attBlocks);

        contentBlocks[0].text += hint;
        attachmentMeta = meta;
      }

      const messagePayload = contentBlocks.length > 1 ? contentBlocks : contentBlocks[0].text;
      const userMsg = { role: "user", content: messagePayload };
      if (attachmentMeta.length > 0) {
        msgAttachments.set(userMsg, attachmentMeta);
        sessionHadAttachments = true;
      }
      messages.push(userMsg);

      if (!titleSet && data.text?.trim()) {
        setSessionTitle(sessionId, data.text.trim());
        titleSet = true;
      }

      if (supersededWhileQueued) return;

      send("thinking");

      if (isSummarizeIntent(data.text)) {
        await handleSummarize(summarizeDeps());
        return;
      }

      if (data.roundtable === true && roundtable?.roundtableAvailable) {
        try {
          const { primaryRoundtable, verifier } = await roundtable.getAgents();
          const discussionContext = pendingDiscussionSummary;
          pendingDiscussionSummary = null;
          const rtResult = await runRoundTable({
            primary:  primaryRoundtable,
            verifier,
            userText: data.text,
            userContent: messagePayload,
            discussionContext,
            forcedSkills,
            sharedTranscript: messages,
            ws,
            sessionId,
            lang: currentLang,
            getAbort: turnLock.getAbort,
            setAbort: turnLock.setAbort,
            isStopped: () => turn?.interrupted === true,
            costOf: (speaker) => turnCostFor(speaker, NO_TOOLS, store),
          });
          if (rtResult?.manifesto?.path) {
            send("roundtable_manifesto", {
              path: `/roundtables/${rtResult.manifesto.path.split("/").pop()}`,
              primaryText: rtResult.manifesto.primaryManifesto,
              verifierText: rtResult.manifesto.verifierManifesto,
            });
          }
        } catch (err) {
          sessionLogger.error("runRoundTable failed", { err: err.message, stack: err.stack });
          logger.error("[ws] round-table error:", err);
          send("error", { text: `Round-table failed: ${err.message}` });
        }
        await sendMemories({ store, send, sessionLogger });
        return;
      }

      if (NO_TOOLS && /^remember\s+that\b/i.test(data.text.trim())) {
        logger.info(`🧠 remember intent | text: ${data.text.substring(0, 40)}`);
        await handleRememberIntent(data.text, emitter);
      }

      const turnContext = await ragStore.earlierContext(data.text, generateEmbedding);
      if (restoredContext) {
        turnContext.unshift(restoredContext);
        restoredContext = null;
      }

      if (turn?.interrupted) return;
      await runAgentTurn({ turnContext, forcedSkills });
    }

    async function runAgentTurn({ turnContext = [], forcedSkills = [] } = {}) {
      const answering = { ...provider() };
      await runAgentLoop(
        messages, emitter, { lang: currentLang, extraSystem: buildWorkspaceDirective(scratchDir, getAllowlist()), turnContext, forcedSkills, onHistoryTrimmed: archiveTrimmedTurns },
        turnLock.getAbort,
        turnLock.setAbort,
      );
      turnLock.setAbort(null);
      tagLastAssistant(messages, answering);
      await sendPendingInterrupts({ store, send });
      await sendMemories({ store, send, sessionLogger });
    }

    async function runDecision(data, decide) {
      const key = data.token ?? data.id;
      if (!claimDecision(key)) return;
      let failed = false;
      await dispatchTurn(null, async (turn) => {
        const tool = await decide(() => { failed = true; });
        if (tool) await continueAfterConfirm(tool, turn);
      });
      if (!failed) return;
      decidedTokens.delete(key);
      await sendPendingInterrupts({ store, send });
    }

    function settingApplied({ setting, value, screen = null, needsRestart = false, switchTo = null }) {
      send("setting_applied", { setting, value, screen, needsRestart });
      if (setting === "language") currentLang = value;
      if (!switchTo || (setting !== "AI_PROVIDER" && provider().name !== switchTo.name)) return false;
      agent.setProvider(switchTo);
      return true;
    }

    function claimDecision(key) {
      if (typeof key !== "string") return true;
      if (decidedTokens.has(key)) {
        logger.info(`[ws] duplicate decision ignored for ${key}`);
        return false;
      }
      decidedTokens.add(key);
      return true;
    }

    async function continueAfterConfirm(tool, turn) {
      if (turn.interrupted || waitsForChoice()) return;
      followModel();
      messages.push(confirmedActionNote(tool));
      send("thinking");
      await runAgentTurn();
    }

    function currentModel() {
      return { name: provider().name, model: provider().model };
    }

    function announceModel() {
      send("provider", providerPayload());
    }

    function askPendingChoice() {
      const { name, model } = currentModel();
      return askHistoryChoice({ provider: name, model }, { agent, messages, send, chatModel });
    }

    function waitsForChoice() {
      if (!askPendingChoice()) return false;
      send("error", { text: `The model is now ${provider().model}: it was changed in another window. Choose first what to do with this chat. Nothing was sent.` });
      return true;
    }

    function followModel() {
      const now = currentModel();
      if (chatModel.name === now.name && chatModel.model === now.model) return;
      if (chatModel.name !== now.name) normalizeMessages(messages);
      updateSessionModel(sessionId, { model: now.model, provider: now.name });
      chatModel = now;
    }

    async function switchModel(data) {
      switchingHere = true;
      try {
        if (!await handleSwitchModel(data, { agent, messages, sessionId, send, startNewChat, chatModel })) return;
        chatModel = currentModel();
        announceModel();
      } finally {
        switchingHere = false;
      }
    }

    async function branchConversation() {
      if (waitsForChoice()) return;
      const parentTurns = realMessages();
      const result = await handleBranchConversation({
        messages, sessionId, msgAttachments, sessionHadAttachments, provider, send, sessionLogger,
        clearDocSessionCache, docSessionId, firstMessageSynthetic,
      });
      if (!result) return;
      indexTurns(parentTurns);
      applySwitch(result);
    }

    async function resumeSession(id) {
      const previousTurns = realMessages();
      const sameSession = id === sessionId;
      const result = await handleResumeSession(id, {
        messages, currentLang, runAgentLoop, emitter, send, sessionLogger,
        getAbort: turnLock.getAbort, setAbort: turnLock.setAbort,
        clearDocSessionCache, docSessionId,
        sessionId, msgAttachments, sessionHadAttachments, firstMessageSynthetic,
        setFirstMessageSynthetic, isClosed: () => socketClosed, provider, resetProviderSession,
      });
      if (!result) return;
      chatModel = currentModel();
      restoredContext = null;
      if (sameSession) indexTurns(previousTurns);
      else openLookup(result.sessionId);
      applySwitch(result);
    }

    function applySwitch(result) {
      switchSessionId(result.sessionId);
      titleSet = result.titleSet;
      providerSessionSourceId = result.providerSessionSourceId;
      firstMessageSynthetic = result.firstMessageSynthetic;
    }

    async function dispatchTurn(turnId, run, { announce = true } = {}) {
      const complete = (status) => { if (announce) send("turn_complete", { turnId, status }); };
      const turn = turnLock.beginChatTurn(turnId);
      try {
        await turnLock.awaitPrevious(turn);
        turnLock.startChatTurn(turn, () => runWithPaths(getAllowlist(), getAllowlist(), scratchDir, () => run(turn)));
        await turn.promise;
        complete(turn.interrupted ? "interrupted" : "completed");
      } catch (err) {
        if (turn.interrupted) {
          complete("interrupted");
          return;
        }
        throw err;
      } finally {
        turnLock.finishChatTurn(turn);
      }
    }

    function setFirstMessageSynthetic(value) {
      firstMessageSynthetic = value;
    }

    function summarizeDeps() {
      return {
        messages, ragStore, runAgentLoop, currentLang, sessionId, docSessionId, providerSessionSourceId,
        provider, resetProviderSession, callTool, clearDocSessionCache, emitter, send, sessionLogger,
        firstMessageSynthetic, setFirstMessageSynthetic, msgAttachments,
        getAbort: turnLock.getAbort, setAbort: turnLock.setAbort,
        offerSummary: (summary) => { unsavedSummary = summary; },
      };
    }

    function archiveTrimmedTurns(dropped, summary = null) {
      const wasSynthetic = firstMessageSynthetic;
      firstMessageSynthetic = false;
      indexTurns(wasSynthetic ? dropped.slice(1) : dropped);
      archiveMessages(sessionId, dropped, { firstMessageSynthetic: wasSynthetic, attachmentsMap: msgAttachments });
      if (summary) appendSummary(sessionId, { content: summary, messages: dropped, firstMessageSynthetic: wasSynthetic });
    }

    /**
     * Thin wrapper so callers don't have to JSON.stringify everywhere.
     * @param {string} type
     * @param {object} [payload]
     */
    function send(type, payload = {}) {
      ws.send(JSON.stringify({ type, ...payload }));
    }
    } catch (err) {
      logger.error("[ws] connection setup error:", err);
      try { sessionLogger.error("[ws] connection setup error", { err: err.message, stack: err.stack }); } catch { /* non-fatal */ }
      try { ws.close(1011, "Server error"); } catch { /* non-fatal */ }
    }
 };
}
