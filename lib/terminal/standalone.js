import { storeBackend } from "../../db/storeShared.js";
import { createInterface } from "readline";
import { createRequire } from "module";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import {
  R, BOLD, DIM, GRAY, GREEN, RED, YELLOW,
  RESET_SCROLL,
  clearScreen,
  initHeader, updateHeaderModel, updateHeaderLang, updateHeaderStorage,
  startSpinner, stopSpinner,
  printQ, QUESTION_PROMPT,
  printMemories,
} from "../utils/chat-utils.js";
import { setTerminalOutput } from "../utils/terminalOutput.js";
import { ensureSecureDir, writeSecureFile } from "../helpers/secureFile.js";
import { stampedFileName } from "../helpers/slug.js";
import { redactSecrets } from "../helpers/redactSecrets.js";
import { askModel } from "../agent/ask-model.js";
import { continuedByOther, keepsProviderSession } from "../agent/provider-session.js";
import { ensureLlamaCpp } from "../helpers/startLlamaCpp.js";
import { makeCliEmitter } from "../emitters/cliEmitter.js";
import {
  buildHistoryText, needsHistoryChoice, normalizeMessages, isSummarizeIntent,
  buildSummaryPrompt, rememberSummary, buildHandoffPrompt,
} from "../emitters/handlers/ws/helpers.js";
import {
  init as initSessions, createSession, setSessionTitle, appendSummary, archiveMessages, compactHistory,
  finaliseSession, sessionScratchDir, getSession, buildResumeContext,
  RESUME_SYSTEM_INSTRUCTIONS,
} from "../helpers/sessions.js";
import {
  isExitCommand, isMemoriesCommand, isSelfCommand, isRememberIntent, isLlamaCppProvider,
  isRestartCommand, isHardRestart, isConfigCommand, isSummarizeCommand, isForgetCommand, isSaveWorkflowCommand,
  isHandoffCommand, isModelCommand, isAttachCommand, buildAttachedUserContent, isDiscussCommand,
  isResumeCommand,
} from "./commands.js";
import { printWelcome, printConfig, saveLang } from "./ui.js";
import { readAttachment } from "./attachments.js";
import { buildWorkspaceDirective } from "../helpers/workspaceDirective.js";
import { isDecisionCommand } from "./confirm.js";
import {
  createTerminalView, createTurnState, createTurnEmitter, readInput, runViewCommand, planDecisionCommand,
  rejectedLine, queuedLine, unknownCommandLine,
} from "./shared.js";
import { restartProcess, slashCompleter } from "./signals.js";
import { state } from "./state.js";
import { hydrateTerminalRuntime } from "./runtime.js";
import { approveConfirmation, decideAndMaybeExecute } from "../routes/api-interrupts.js";
import { PROPOSE_TOOL } from "../helpers/confirmableTools.js";
import { createRagStore } from "../context/ragStore.js";
import { generateEmbedding as embedText } from "../helpers/embeddings.js";
import logger from "../helpers/logger.js";
import { confirmedActionNote } from "../agent/confirm-continue.js";
import { saveWorkflowMemory } from "../agent/workflow-detection.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const { version } = require(resolve(ROOT, "package.json"));

export async function runStandalone(initialReasoning, deps = {}) {
  const stdin  = deps.stdin  ?? process.stdin;
  const stdout = deps.stdout ?? process.stdout;
  const root   = deps.root   ?? ROOT;
  const out = (text) => stdout.write(text);
  setTerminalOutput(stdout);

  const view = createTerminalView(initialReasoning);

  const { store = null, runWithPaths, getAllowlist } = await (deps.hydrateRuntime ?? hydrateTerminalRuntime)({
    log: (msg) => out(`${GRAY}  (${msg})${R}\n`),
  });

  const processAttachments = deps.processAttachments
    ?? (await import("../handlers/attachments/index.js")).processAttachments;

  const generateEmbedding = deps.generateEmbedding ?? embedText;

  const createAgent = deps.createAgent ?? (await import("../agent.js")).createAgent;

  const isLlamaCpp = !deps.createAgent && isLlamaCppProvider(process.env.AI_PROVIDER);

  if (isLlamaCpp) {
    out(`${GRAY}  Starting llama.cpp engine…${R}\n`);
    try {
      await ensureLlamaCpp();
      out(`${GREEN}  ✓ llama.cpp ready${R}\n\n`);
    } catch (e) {
      out(`\n${RED}  ✖ Could not start llama.cpp: ${e.message}${R}\n\n`);
      process.exit(1);
    }
  }

  let agent;
  try {
    agent = await createAgent({ root, version, clientName: "aperio-chat-cli" });
  } catch (e) {
    out(`${RED}  failed to start agent: ${e.message}${R}\n`);
    process.exit(1);
  }

  const { runAgentLoop: baseRunAgentLoop, handleRememberIntent, fetchMemories, buildGreeting, NO_TOOLS, provider, callTool, resetProviderSession } = agent;

  initSessions(root);
  let sessionId, scratchDir;
  let providerSessionSourceId = null;
  function startNewSession() {
    sessionId = createSession({ model: provider.model, provider: provider.name, source: "terminal" });
    providerSessionSourceId = sessionId;
    state.sessionId = sessionId;
    scratchDir = sessionScratchDir(sessionId);
  }
  startNewSession();
  const runAgentLoop = (messages, emitter, opts = {}, getAbort, setAbort) =>
    baseRunAgentLoop(
      messages,
      emitter,
      keepsProviderSession(provider)
        ? { ...opts, terminal: true, aperioSessionId: providerSessionSourceId }
        : { ...opts, terminal: true },
      getAbort,
      setAbort,
    );

  if (store) updateHeaderStorage(storeBackend(store));
  initHeader("standalone", `${provider.name} (${provider.model})`, view.showReasoning, view.lang);

  const rl       = createInterface({ input: stdin, output: stdout, prompt: QUESTION_PROMPT, completer: slashCompleter });
  const messages = [];
  state.sessionMessages = messages;
  state.firstMessageSynthetic = false;
  let pendingAttachmentBlocks = [];
  let lastSummary = "";
  let ragStore = createRagStore();

  function indexTurns(turns) {
    ragStore.index(turns, generateEmbedding).catch((err) => logger.warn("[terminal] ragStore.index failed:", err.message));
  }

  function realMessages(list = messages) {
    return state.firstMessageSynthetic ? list.slice(1) : [...list];
  }

  function resetLookup() {
    ragStore.close();
    ragStore = createRagStore();
  }

  let abortController = null;
  const abortHooks = {
    getAbort: () => abortController,
    setAbort: (controller) => { abortController = controller; state.standaloneAbort = controller; },
  };
  let titleSet        = false;
  let turnInFlight    = false;
  let awaitingLine    = false;

  const { strings, decisions, workflows, modelSwitch, summaryOffer } = createTurnState(view);
  const { pending } = decisions;

  function switchModelTo(choice) {
    if (!choice.history && needsHistoryChoice(messages, agent.provider.name, choice.provider)) {
      modelSwitch.ask(choice);
      makeEmitter().send({ type: "switch_needs_choice", model: choice.model });
      return;
    }
    const prevProvider = agent.provider.name;
    try {
      agent.setProvider({ name: choice.provider, model: choice.model });
      if (choice.history === "new") startNewChat();
      else if (prevProvider !== agent.provider.name) normalizeMessages(messages);
      updateHeaderModel(`${agent.provider.name} (${agent.provider.model})`);
      out(`\n${GREEN}  ✓ switched to ${agent.provider.name} / ${agent.provider.model}${R}\n\n`);
    } catch (e) {
      out(`\n${RED}  model switch failed: ${e.message}${R}\n\n`);
    }
  }

  function settingApplied({ setting, value, switchTo, needsRestart }) {
    if (needsRestart) out(`${GRAY}  /restart --hard${R}\n\n`);
    if (setting === "language") {
      view.lang = saveLang(value);
      updateHeaderLang(view.lang);
    }
    if (!switchTo || (setting !== "AI_PROVIDER" && agent.provider.name !== switchTo.name)) return false;
    switchModelTo({ provider: switchTo.name, model: switchTo.model });
    return true;
  }

  async function handleDecision(plan) {
    const { entry, decision } = plan;
    pending.remove(entry);

    if (decision === "reject") {
      if (entry.tool === PROPOSE_TOOL) await decideAndMaybeExecute({ store, id: entry.token, body: { decision } });
      out(rejectedLine(entry.tool, strings()));
      promptUser();
      return;
    }

    startSpinner(strings().spin_applying);
    let approved = null;
    let applied = null;
    try {
      const text = await runWithPaths(getAllowlist(), getAllowlist(), scratchDir, () =>
        approveConfirmation({ store, callTool, token: entry.token, tool: entry.tool, onApplied: (change) => { applied = change; } }));
      stopSpinner();
      out(`\n${GREEN}  ✓ ${entry.tool}${R}\n${text}\n\n`);
      approved = { role: "assistant", content: text };
    } catch (e) {
      stopSpinner();
      out(`\n${RED}  ✖ ${entry.tool} failed: ${e.message}${R}\n\n`);
    }
    const switched = applied !== null && settingApplied(applied);
    if (approved && !switched) messages.push(approved);
    if (approved && entry.tool !== PROPOSE_TOOL) {
      messages.push(confirmedActionNote(entry.tool));
      startSpinner();
      await runTurn();
    }
    promptUser();
  }

  async function runTurn(turnContext = []) {
    turnInFlight = true;
    try {
      await runWithPaths(getAllowlist(), getAllowlist(), scratchDir, () =>
        runAgentLoop(
          messages, makeEmitter(), { extraSystem: buildWorkspaceDirective(scratchDir, getAllowlist()), lang: view.lang, turnContext, onHistoryTrimmed: archiveTrimmedTurns },
          abortHooks.getAbort,
          abortHooks.setAbort,
        )
      );
    } catch (e) {
      if (e.name === "AbortError") {
        out(`\n${GRAY}  ↩ generation stopped${R}\n\n`);
      } else {
        out(`\n${RED}  error: ${e.message}${R}\n\n`);
      }
    } finally {
      turnInFlight = false;
      stopSpinner();
    }
  }

  const makeEmitter = () => createTurnEmitter({ onTurnDone: promptUser, view, out, decisions, workflows, summaryOffer });

  function makeSilentEmitter() {
    return makeCliEmitter(() => {}, { stopSpinner, startSpinner }, { showReasoning: view.showReasoning, strings: strings(), out });
  }

  function archiveTrimmedTurns(dropped, summary = null) {
    indexTurns(realMessages(dropped));
    const firstMessageSynthetic = state.firstMessageSynthetic;
    state.firstMessageSynthetic = false;
    archiveMessages(sessionId, dropped, { firstMessageSynthetic });
    if (summary) appendSummary(sessionId, { content: summary, messages: dropped, firstMessageSynthetic });
  }

  function rotateContext(doc, note) {
    indexTurns(realMessages());
    try { appendSummary(sessionId, { content: doc, messages, firstMessageSynthetic: state.firstMessageSynthetic }); } catch (err) {
      out(`\n${GRAY}  could not save the summary to the session: ${err.message}${R}\n`);
    }
    state.firstMessageSynthetic = compactHistory(sessionId, messages, note, {
      firstMessageSynthetic: state.firstMessageSynthetic,
    });
  }

  async function handleSummarize() {
    if (messages.length < 3) {
      out(`\n${GRAY}  Not enough history to summarize.${R}\n\n`);
      promptUser();
      return;
    }

    startSpinner(strings().spin_summarizing);

    let summary = "";
    try {
      summary = await askModel(runAgentLoop, buildSummaryPrompt(buildHistoryText(messages)), {
        emitter: makeSilentEmitter(), opts: { noTools: true, isolatedProviderSession: true }, ...abortHooks,
      });
    } catch (e) {
      stopSpinner();
      out(`\n${RED}  summarize failed: ${e.message}${R}\n\n`);
      promptUser();
      return;
    }

    if (!summary?.trim()) {
      makeEmitter().send({ type: "context_summarized", ok: false, reason: "The model wrote no summary." });
      return;
    }

    rotateContext(summary, `[Conversation summary]\n${summary}`);
    if (keepsProviderSession(provider)) resetProviderSession?.(providerSessionSourceId, provider.name);

    lastSummary = summary;
    makeEmitter().send({ type: "context_summarized", ok: true });
  }

  async function saveSummary() {
    startSpinner(strings().spin_saving);
    let ok = true;
    try {
      await rememberSummary(callTool, lastSummary);
    } catch (err) {
      ok = false;
      logger.warn("[terminal] could not save the summary to memory:", err.message);
    }
    lastSummary = "";
    makeEmitter().send({ type: "summary_saved", ok });
  }

  async function handleHandoff(focus) {
    if (messages.length < 2) {
      out(`\n${YELLOW}  ⚠ not enough conversation to hand off yet.${R}\n\n`);
      promptUser();
      return;
    }

    startSpinner(strings().spin_handoff);

    const { focusLine, prompt } = buildHandoffPrompt(focus, buildHistoryText(messages));

    let doc = "";
    try {
      doc = await askModel(runAgentLoop, prompt, {
        emitter: makeSilentEmitter(), opts: { noTools: true, isolatedProviderSession: true }, ...abortHooks,
      });
      if (!doc?.trim()) throw new Error("The model wrote no handoff.");
    } catch (e) {
      stopSpinner();
      out(`\n${RED}  handoff failed: ${e.message}${R}\n\n`);
      promptUser();
      return;
    }

    const HANDOFFS_DIR = resolve(root, "var/handoffs");
    const filePath = resolve(HANDOFFS_DIR, stampedFileName("aperio-handoff", focusLine, "session"));

    try {
      ensureSecureDir(HANDOFFS_DIR);
      writeSecureFile(filePath, redactSecrets(doc));
    } catch (e) {
      out(`\n${RED}  failed to write handoff: ${e.message}${R}\n\n`);
      promptUser();
      return;
    }

    out(`\n${GREEN}  ✓ handoff written:${R} ${filePath}\n\n`);
    promptUser();
  }

  async function handleResume(id) {
    if (id === sessionId) archiveMessages(id, messages, { firstMessageSynthetic: state.firstMessageSynthetic });
    const session = getSession(id);
    if (!session) {
      out(`\n${RED}  session not found: ${id}${R}\n\n`);
      promptUser();
      return;
    }
    if (id !== sessionId) finaliseCurrentSession();

    out(`\n${GRAY}  ⟳ resuming "${session.title ?? "Untitled"}"…${R}\n`);
    const previousTurns = realMessages();
    if (id !== sessionId) resetLookup();
    const shareable = !needsHistoryChoice(session.messages, session.provider, provider.name);
    indexTurns(id === sessionId ? previousTurns : shareable ? session.messages : []);
    sessionId = id;
    state.sessionId = id;
    scratchDir = sessionScratchDir(id);
    messages.length = 0;
    titleSet = true;
    providerSessionSourceId = id;
    if (continuedByOther(session, provider)) resetProviderSession?.(id, provider.name);
    messages.push({ role: "user", content: buildResumeContext(session) });
    state.firstMessageSynthetic = true;
    startSpinner();

    try {
      await runWithPaths(getAllowlist(), getAllowlist(), scratchDir, () =>
        runAgentLoop(messages, makeEmitter(), { noTools: true, extraSystem: RESUME_SYSTEM_INSTRUCTIONS })
      );
    } catch (e) {
      stopSpinner();
      if (e.name !== "AbortError")
        out(`\n${RED}  resume error: ${e.message}${R}\n\n`);
      promptUser();
    }
  }

  function finaliseCurrentSession() {
    try {
      finaliseSession(sessionId, messages, null, false, { firstMessageSynthetic: state.firstMessageSynthetic });
    } catch { }
    state.sessionId = null;
  }

  function startNewChat() {
    finaliseCurrentSession();
    if (abortController) { try { abortController.abort(); } catch { } abortController = null; }
    messages.length = 0;
    resetLookup();
    pendingAttachmentBlocks = [];
    titleSet = false;
    state.firstMessageSynthetic = false;
    startNewSession();
  }

  function promptUser() {
    if (turnInFlight) return;
    abortController  = null;
    state.standaloneAbort = null;
    decisions.flush(out);
    printQ();
    if (awaitingLine) return;
    awaitingLine = true;
    rl.once("line", async line => {
      awaitingLine = false;
      const { raw, cmd } = readInput(line);
      if (!raw) { promptUser(); return; }

      if (summaryOffer.answer(raw, { out, save: saveSummary, skip: promptUser })) return;

      if (isExitCommand(cmd)) {
        finaliseCurrentSession();
        state.sessionMessages = null;
        out(RESET_SCROLL);
        out(`${GRAY}  bye${R}\n`);
        process.exit(0);
      }

      if (runViewCommand(cmd, { view, out, proxy: false, version, onLang: updateHeaderLang })) {
        promptUser();
        return;
      }

      if (isMemoriesCommand(cmd)) {
        try   { const { parsed } = await fetchMemories(); out("\n"); printMemories(parsed); }
        catch { out(`${GRAY}  no memories${R}\n\n`); }
        promptUser();
        return;
      }

      if (isSelfCommand(cmd)) {
        try   { const text = await callTool("self_recall", { limit: 50 }); out(`\n${typeof text === "string" ? text : ""}\n\n`); }
        catch { out(`${GRAY}  no self-memories${R}\n\n`); }
        promptUser();
        return;
      }

      if (isRestartCommand(cmd)) {
        if (isHardRestart(cmd)) {
          restartProcess({ rl, beforeSpawn: finaliseCurrentSession });
          return;
        }
        startNewChat();
        clearScreen();
        await greet();
        return;
      }

      if (isConfigCommand(cmd)) {
        await printConfig();
        promptUser();
        return;
      }

      if (isSummarizeCommand(cmd)) {
        await handleSummarize();
        return;
      }

      if (isHandoffCommand(cmd)) {
        const focus = cmd.replace(/^handoff\s*/i, "").trim();
        await handleHandoff(focus || undefined);
        return;
      }

      if (isResumeCommand(cmd)) {
        const id = cmd.replace(/^resume\s+/i, "").trim();
        await handleResume(id);
        return;
      }

      if (isModelCommand(cmd)) {
        const choice = modelSwitch.read(cmd, out);
        if (choice) switchModelTo(choice);
        promptUser();
        return;
      }

      if (isForgetCommand(cmd)) {
        const id = cmd.replace(/^forget\s+/, "").trim();
        try {
          await callTool("forget", { id });
          out(`\n${GREEN}  ✓ memory deleted${R}\n\n`);
        } catch (e) {
          out(`\n${RED}  delete failed: ${e.message}${R}\n\n`);
        }
        promptUser();
        return;
      }

      if (isSaveWorkflowCommand(cmd)) {
        const workflow = workflows.plan(cmd, out);
        if (!workflow) { promptUser(); return; }
        try {
          await saveWorkflowMemory(callTool, workflow);
          workflows.clear();
          makeEmitter().send({ type: "workflow_saved", title: workflow.title, steps: workflow.steps });
        } catch (e) {
          out(`\n${RED}  could not save the workflow: ${e.message}${R}\n\n`);
          promptUser();
        }
        return;
      }

      if (isDecisionCommand(cmd)) {
        const plan = planDecisionCommand(pending, cmd, out, strings());
        if (!plan) { promptUser(); return; }
        await handleDecision(plan);
        return;
      }

      if (isAttachCommand(cmd)) {
        const filePath = cmd.replace(/^attach\s+/i, "").trim();
        const att = await readAttachment(filePath);
        if (att.error) {
          out(`\n${RED}  ✖ ${att.error}${R}\n\n`);
          promptUser();
          return;
        }
        startSpinner(strings().spin_attachment);
        try {
          const { contentBlocks } = await processAttachments([att], root, {
            storageDir: join(scratchDir, "attachments"),
            urlBase: `/scratch/${sessionId}/attachments`,
          });
          pendingAttachmentBlocks.push(...contentBlocks);
          stopSpinner();
          out(queuedLine(att));
        } catch (e) {
          stopSpinner();
          out(`\n${RED}  ✖ attach failed: ${e.message}${R}\n\n`);
        }
        promptUser();
        return;
      }

      if (isDiscussCommand(cmd)) {
        out(
          `\n${YELLOW}  ⚠ Round-table (discuss) needs the Aperio server running.${R}\n` +
          `${GRAY}  It uses two agents deliberating together, which lives on the server.${R}\n` +
          `${DIM}  Start it in another terminal with ${R}${BOLD}npm run start:local${R}${DIM}, then run ${R}${BOLD}npm run chat:local${R}${DIM} again —${R}\n` +
          `${DIM}  it connects automatically and ${R}${BOLD}/discuss on${R}${DIM} will work.${R}\n\n`
        );
        promptUser();
        return;
      }

      if (raw.startsWith("/")) {
        out(unknownCommandLine(cmd));
        promptUser();
        return;
      }

      if (!titleSet && raw) {
        setSessionTitle(sessionId, raw);
        titleSet = true;
      }

      const userContent = buildAttachedUserContent(pendingAttachmentBlocks, raw);
      pendingAttachmentBlocks = [];

      messages.push({ role: "user", content: userContent });
      startSpinner();

      if (NO_TOOLS && isRememberIntent(raw)) {
        await handleRememberIntent(raw, makeEmitter());
        promptUser();
        return;
      }

      if (isSummarizeIntent(raw)) {
        await handleSummarize();
        return;
      }

      await runTurn(await ragStore.earlierContext(raw, generateEmbedding));
      promptUser();
    });
  }

  async function greet() {
    printWelcome({ showExamples: view.showExamples, lang: view.lang });
    try {
      const { staticGreeting } = await buildGreeting(view.lang);
      const emitter = makeEmitter();
      emitter.send({ type: "stream_start" });
      emitter.send({ type: "token", text: staticGreeting });
      emitter.send({ type: "stream_end" });
    } catch (e) {
      out(`\n${RED}  startup error: ${e.message}${R}\n\n`);
      promptUser();
    }
  }

  await greet();
}
