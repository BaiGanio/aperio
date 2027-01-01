import { varDir } from "../helpers/runtimeRoot.js";
import { maskOriginals } from "../privacy/redact.js";
import { join } from "path";
import { writeFileSync, appendFileSync, existsSync, mkdirSync } from "fs";
import { makeWsEmitter } from "../emitters/wsEmitter.js";
import { watchFailure } from "../emitters/watchFailure.js";
import logger from "../helpers/logger.js";
import { stampedFileName } from "../helpers/slug.js";

const DEFAULT_MAX_ROUNDS = 3;
const ROUNDTABLES_DIR = varDir("roundtables");

const PHASE_LABELS = {
  answer:   "Answer",
  review:   "Review",
  revise:   "Revision",
  rereview: "Re-review",
};

const VERDICT_LINES = {
  agreed:      "✅ Consensus reached",
  interrupted: "⚠️ Interrupted before consensus",
};
const verdictLine = (verdict) => VERDICT_LINES[verdict] ?? "❌ No consensus";

function agentLabel(agent, role) {
  const character = agent?.character ? ` — ${agent.character}` : "";
  const who = agent ? `${agent.provider.name} (${agent.provider.model})` : role;
  return `${role === "primary" ? "Agent A" : "Agent B"}${character} · ${who}`;
}

function recordPath(kind, sessionId, userText) {
  const name = sessionId ? `aperio-${kind}-${sessionId}.md` : stampedFileName(`aperio-${kind}`, userText, "discussion");
  return join(ROUNDTABLES_DIR, name);
}

export function writeRoundtableRecord({ sessionId, userText, turns, agents, verdict, agreedText, discussionContext }) {
  if (process.env.NODE_ENV === "test") return null;

  const filePath = recordPath("roundtable", sessionId, userText);

  const sections = turns.flatMap((t, i) => {
    const phaseLabel = PHASE_LABELS[t.phase] ?? t.phase;
    const charTag = t.character ? ` (${t.character})` : "";
    const agentTag = t.agentId === "primary" ? "Agent A" : "Agent B";
    const modelTag = t.model ? ` [${t.model}]` : "";
    return [`### ${i + 1}. ${agentTag}${charTag}${modelTag} — ${phaseLabel}`, ``, String(t.text).trim(), ``];
  });

  const discussionDate = new Date().toISOString();
  const discussion = [
    ``,
    `---`,
    ``,
    `## Discussion — ${discussionDate}`,
    ``,
    `- **Verdict:** ${verdictLine(verdict)} (${turns.length} turns)`,
    ``,
    `### Question`,
    ``,
    String(userText).trim(),
    ``,
    ...(discussionContext
      ? [`### Shared context (summary of prior conversation)`, ``, String(discussionContext).trim(), ``]
      : []),
    ...sections,
    ...(verdict === "agreed" && agreedText
      ? [`### Final consensus`, ``, String(agreedText).trim(), ``]
      : []),
  ].join("\n");

  try {
    mkdirSync(ROUNDTABLES_DIR, { recursive: true });
    if (!existsSync(filePath)) {
      const sessionHeader = [
        `# Round-table session${sessionId ? ` ${sessionId}` : ""}`,
        ``,
        `- **Session ID:** ${sessionId ?? "n/a"}`,
        `- **Agent A:** ${agentLabel(agents.primary, "primary")}`,
        `- **Agent B:** ${agentLabel(agents.verifier, "verifier")}`,
      ].join("\n");
      writeFileSync(filePath, sessionHeader, "utf-8");
    }
    appendFileSync(filePath, discussion, "utf-8");
    return filePath;
  } catch (err) {
    logger.error(`[roundtable] failed to write discussion record: ${err.message}`);
    return null;
  }
}
export function writeRoundtableManifesto({ sessionId, userText, primaryManifesto, verifierManifesto, agents, verdict }) {
  const filePath = recordPath("manifesto", sessionId, userText);

  const content = [
    `# Manifesto`,
    ``,
    `**Question:** ${String(userText).trim()}`,
    `**Verdict:** ${verdictLine(verdict)}`,
    ``,
    `---`,
    ``,
    `## ${agentLabel(agents.primary, "primary")}`,
    ``,
    String(primaryManifesto).trim(),
    ``,
    `---`,
    ``,
    `## ${agentLabel(agents.verifier, "verifier")}`,
    ``,
    String(verifierManifesto).trim(),
    ``,
  ].join("\n");

  try {
    mkdirSync(ROUNDTABLES_DIR, { recursive: true });
    writeFileSync(filePath, content, "utf-8");
    return filePath;
  } catch (err) {
    logger.error(`[roundtable] failed to write manifesto: ${err.message}`);
    return null;
  }
}

// Leading-AGREED detector — tolerates markdown bold wrappers like `**AGREED:**`.
// The `\*{0,2}` slots before and after `AGREED:` consume opening/closing `**`.
const AGREED_LEAD_RE = /^\s*\*{0,2}\s*agreed\s*:\s*\*{0,2}\s*/i;
const AGREED_ANYWHERE_RE = /\bagreed\b/i;

/**
 * Detect whether a peer agent's reply is an explicit agreement.
 *
 * Rule (from plan §4.3): the FIRST non-whitespace token must be `AGREED:`
 * (case-insensitive, optional leading `**`). Anything else is an objection.
 * If "AGREED" appears mid-text but not at the start, the reply is `malformed`
 * — the orchestrator may re-prompt the agent once with stricter instructions.
 *
 * @param {string} text
 * @returns {{ agreed: boolean, malformed: boolean, body: string }}
 */
export function parseAgreement(text) {
  if (text == null || typeof text !== "string") return { agreed: false, malformed: false, body: "" };
  const trimmed = text.trim();
  if (!trimmed) return { agreed: false, malformed: false, body: "" };
  if (AGREED_LEAD_RE.test(trimmed)) {
    const body = trimmed.replace(AGREED_LEAD_RE, "").replace(/\*+\s*$/, "").trim();
    return { agreed: true, malformed: false, body };
  }
  if (AGREED_ANYWHERE_RE.test(trimmed)) {
    return { agreed: false, malformed: true, body: trimmed };
  }
  return { agreed: false, malformed: false, body: trimmed };
}

/**
 * Flatten a peer agent's reply into plain text suitable for embedding in the
 * other agent's prompt. Strips `tool_use` and `tool_result` blocks so Anthropic
 * doesn't 400 on dangling tool_use IDs from the cross-agent transcript view.
 *
 * @param {string|Array<{type:string,text?:string}>} reply
 * @returns {string}
 */
export function foldReplyToPlainText(reply) {
  if (reply == null) return "";
  if (typeof reply === "string") return reply.trim();
  if (Array.isArray(reply)) {
    return reply
      .filter(b => b?.type === "text" && typeof b.text === "string")
      .map(b => b.text)
      .join("\n")
      .trim();
  }
  if (typeof reply === "object" && typeof reply.text === "string") return reply.text.trim();
  return String(reply).trim();
}

function quoteBlock(text) {
  return String(text ?? "").replace(/\r?\n/g, "\n> ");
}

/**
 * Detect when an agent's reply is actually a provider/transport error that
 * leaked through `runAgentLoop` as content. Two shapes occur in the wild:
 *
 *  - The OpenAI-compatible error envelope returned verbatim by the llamacpp loop
 *    when `response.ok` is false:
 *    `{"error":{"message":"...","type":"invalid_request_error",...}}`
 *  - A request-layer fallback (timeout/network) wrapped in the ⚠️ marker the
 *    loop also emits via `stream_end`.
 *
 * Returns a short, human-readable error string when detected, otherwise null.
 */
export function detectProviderError(reply) {
  if (typeof reply !== "string") return null;
  const trimmed = reply.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("⚠️")) return trimmed.replace(/^⚠️\s*/, "").trim();
  if (trimmed.startsWith("{") && /"error"\s*:/.test(trimmed)) {
    try {
      const parsed = JSON.parse(trimmed);
      const msg = parsed?.error?.message || parsed?.error || parsed?.message;
      if (msg) return String(msg).trim();
    } catch { /* not JSON — fall through */ }
  }
  return null;
}

export function buildAnswerPrompt(userText) {
  return `PHASE: ANSWER\n${userText}`;
}
export function buildReviewPrompt(userText, a1) {
  return `PHASE: REVIEW\nOriginal user question:\n> ${quoteBlock(userText)}\n\nAgent A's answer:\n> ${quoteBlock(a1)}`;
}
export function buildRevisePrompt(userText, lastA, lastB) {
  return `PHASE: REVISE\nOriginal user question:\n> ${quoteBlock(userText)}\n\nYour previous answer:\n> ${quoteBlock(lastA)}\n\nAgent B's objections:\n> ${quoteBlock(lastB)}`;
}
export function buildRereviewPrompt(userText, priorObjections, revisedA) {
  return `PHASE: REREVIEW\nOriginal user question:\n> ${quoteBlock(userText)}\n\nYour prior objections:\n> ${quoteBlock(priorObjections)}\n\nAgent A's revised answer:\n> ${quoteBlock(revisedA)}`;
}

export function buildManifestoPrompt(userText, character) {
  const charContext = character ? ` as a ${character}` : "";
  return `PHASE: MANIFESTO\nThe round-table discussion has concluded${charContext}. The original question was:\n\n> ${quoteBlock(userText)}\n\nWrite your personal manifesto — a final statement of your convictions on this matter. This is not a summary of the discussion or the consensus. It is your individual voice, your principles, your final word.\n\nKeep it to 5–6 sentences maximum. Plain prose — no headings, no bullet lists, and no preamble about tensions or philosophy. State your conviction directly and stop.`;
}

/**
 * Wrap a PHASE-prefixed text prompt together with any user-uploaded attachment
 * blocks (images, inlined text files, PDFs, etc.) into the multi-block
 * `content` format providers expect.
 *
 * Used for the first turn of each agent (ANSWER for A, REVIEW for B) so both
 * agents see what the user uploaded. Subsequent rounds re-use each agent's
 * own message buffer, where the attachments already live, so we don't repeat.
 *
 * wsHandler builds `userContent` as `[{type:"text", text:data.text}, ...attBlocks]`.
 * The first block is the user's typed text, which is already folded into
 * `promptText` (with PHASE: prefix), so we skip it. Everything after is real
 * attachment payload — text-file inlines, image data, etc. — and must be kept
 * regardless of block type. (Earlier versions filtered by `type !== "text"`,
 * which silently dropped inlined json/md/code/docx/pdf/pptx file content.)
 *
 * If `userContent` is a string (no attachments), we just return the prompt as
 * a string — preserves the lighter back-compat format.
 */
export function withUserAttachments(promptText, userContent) {
  if (!Array.isArray(userContent)) return promptText;
  const attachmentBlocks = userContent.slice(1).filter(Boolean);
  if (attachmentBlocks.length === 0) return promptText;
  return [{ type: "text", text: promptText }, ...attachmentBlocks];
}

export async function runRoundTable({
  primary,
  verifier,
  userText,
  userContent = null,
  discussionContext = null,
  forcedSkills = [],
  sharedTranscript,
  ws,
  sessionId = null,
  lang = "en",
  maxRounds = Number(process.env.ROUNDTABLE_MAX_ROUNDS) || DEFAULT_MAX_ROUNDS,
  getAbort = () => null,
  setAbort = () => {},
  isStopped = () => false,
  costOf = () => null,
}) {
  if (!primary || !verifier) throw new Error("runRoundTable requires both primary and verifier agents");
  if (!userText || !String(userText).trim()) throw new Error("runRoundTable requires non-empty userText");

  const baseEmitter = makeWsEmitter(ws);
  const aEmitter    = makeWsEmitter(ws, { agentId: "primary",  persona: primary.persona  ?? "primary",  cost: costOf(primary)  });
  const bEmitter    = makeWsEmitter(ws, { agentId: "verifier", persona: verifier.persona ?? "verifier", cost: costOf(verifier) });

  const aMessages = [];
  const bMessages = [];

  const positions = { primary: "", verifier: "" };
  const transcript = [];
  let lastObjections = "";
  let agentTurns = 0;
  let agreed = false;
  let agreedText = "";

  const redactionMap = new Map();
  const forModel = (text) => maskOriginals(text, redactionMap);
  const sharedReply = (text) => {
    const content = forModel(text);
    return { role: "assistant", content, ...(content === text ? {} : { _redactedDisplayText: text }) };
  };

  const aborted = () => isStopped() || Boolean(getAbort()?.signal?.aborted);

  async function turn(agent, msgs, emitter, phase, content) {
    const agentId = agent === primary ? "primary" : "verifier";
    baseEmitter.send({ type: "roundtable_phase", phase, agent_id: agentId });
    msgs.push({ role: "user", content });
    const watched = watchFailure(emitter);
    const reply = await agent.runAgentLoop(
      msgs,
      watched.emitter,
      {
        lang,
        forcedSkills,
        redactionMap,
        aperioSessionId: sessionId,
        providerSessionKey: `${agent.provider.name}:roundtable-${agentId}`,
      },
      getAbort,
      setAbort,
    );
    agentTurns += 1;
    const folded = foldReplyToPlainText(reply);
    if (aborted()) return folded;
    const providerErr = watched.failure ?? detectProviderError(folded);
    if (providerErr) {
      const err = new Error(providerErr);
      err.roundtableAgentId = agentId;
      err.roundtablePhase = phase;
      throw err;
    }
    transcript.push({
      phase,
      agentId,
      name: agent.provider.name,
      model: agent.provider.model,
      character: agent.character ?? null,
      text: folded,
    });
    return folded;
  }

  const recordDiscussion = (verdict) => {
    if (transcript.length === 0) return;
    writeRoundtableRecord({
      sessionId,
      userText,
      turns: transcript,
      agents: { primary, verifier },
      verdict,
      agreedText,
      discussionContext,
    });
  };

  const contextBlock = discussionContext && String(discussionContext).trim()
    ? `Shared context (summary of the prior conversation):\n${String(discussionContext).trim()}\n\n---\n\n`
    : "";

  try {
    if (aborted()) return _emitAborted(baseEmitter, agentTurns);

    const answerContent = withUserAttachments(contextBlock + buildAnswerPrompt(userText), userContent);
    const a1 = await turn(primary, aMessages, aEmitter, "answer", answerContent);
    positions.primary = a1;
    if (aborted()) return _emitAborted(baseEmitter, agentTurns);

    const reviewContent = withUserAttachments(contextBlock + buildReviewPrompt(userText, forModel(a1)), userContent);
    const b1 = await turn(verifier, bMessages, bEmitter, "review", reviewContent);
    positions.verifier = b1;
    lastObjections = b1;

    const b1Parse = parseAgreement(b1);
    if (b1Parse.agreed) { agreed = true; agreedText = b1Parse.body || a1; }

    let lastA = a1;
    let lastB = b1;
    let round = 2;
    while (!agreed && round <= maxRounds && !aborted()) {
      const aN = await turn(primary, aMessages, aEmitter, "revise", buildRevisePrompt(userText, forModel(lastA), forModel(lastB)));
      const aParse = parseAgreement(aN);
      if (aParse.agreed) { agreed = true; agreedText = aParse.body || lastB; break; }
      positions.primary = aN;
      lastA = aN;
      if (aborted()) break;

      const bN = await turn(verifier, bMessages, bEmitter, "rereview", buildRereviewPrompt(userText, forModel(lastObjections), forModel(lastA)));
      const bParse = parseAgreement(bN);
      if (bParse.agreed) { agreed = true; agreedText = bParse.body || lastA; break; }
      positions.verifier = bN;
      lastB = bN;
      lastObjections = bN;
      round += 1;
    }
  } catch (err) {
    if (err?.roundtableAgentId) {
      logger.error(`[roundtable] ${err.roundtableAgentId} provider error during ${err.roundtablePhase}: ${err.message}`);
      baseEmitter.send({
        type: "roundtable_error",
        agent_id: err.roundtableAgentId,
        phase: err.roundtablePhase,
        message: err.message,
        rounds: agentTurns,
      });
      recordDiscussion("interrupted");
      return { agreed: false, positions, rounds: agentTurns, interrupted: true, error: err.message };
    }
    logger.error("[roundtable] orchestrator failed:", err);
    baseEmitter.send({ type: "error", text: `Round-table failed: ${err.message}` });
    recordDiscussion("interrupted");
    return { agreed: false, positions, rounds: agentTurns, interrupted: true };
  }

  if (aborted()) { recordDiscussion("interrupted"); return _emitAborted(baseEmitter, agentTurns); }

  if (agreed) {
    baseEmitter.send({
      type: "roundtable_agreed",
      text: agreedText,
      agents: [
        { id: "primary",  name: primary.provider.name,   model: primary.provider.model },
        { id: "verifier", name: verifier.provider.name,  model: verifier.provider.model },
      ],
      rounds: agentTurns,
    });
    sharedTranscript?.push(sharedReply(agreedText));
    recordDiscussion("agreed");
    const manifestoResult = await _generateManifestos({ redactionMap, primary, verifier, aMessages, bMessages, aEmitter, bEmitter, baseEmitter, userText, sessionId, agents: { primary, verifier }, verdict: "agreed", getAbort, setAbort, aborted });
    return { agreed: true, text: agreedText, rounds: agentTurns + (manifestoResult?.turns ?? 0), ...(manifestoResult ? { manifesto: manifestoResult } : {}) };
  }

  baseEmitter.send({
    type: "roundtable_no_agreement",
    positions: [
      { agent_id: "primary",  text: positions.primary  },
      { agent_id: "verifier", text: positions.verifier },
    ],
    rounds: agentTurns,
  });
  sharedTranscript?.push(sharedReply(
    `[Round-table — no consensus after ${agentTurns} turns]\n\n**Agent A:**\n${positions.primary}\n\n**Agent B:**\n${positions.verifier}`,
  ));
  recordDiscussion("no_agreement");
  const manifestoResult = await _generateManifestos({ redactionMap, primary, verifier, aMessages, bMessages, aEmitter, bEmitter, baseEmitter, userText, sessionId, agents: { primary, verifier }, verdict: "no_agreement", getAbort, setAbort, aborted });
  return { agreed: false, positions, rounds: agentTurns + (manifestoResult?.turns ?? 0), ...(manifestoResult ? { manifesto: manifestoResult } : {}) };
}

async function _generateManifestos({ redactionMap, primary, verifier, aMessages, bMessages, aEmitter, bEmitter, baseEmitter, userText, sessionId, agents, verdict, getAbort, setAbort, aborted }) {
  try {
    let turns = 0;
    const _turn = async (agent, msgs, emitter, agentId) => {
      baseEmitter.send({ type: "roundtable_phase", phase: "manifesto", agent_id: agentId });
      const content = buildManifestoPrompt(userText, agent.character);
      msgs.push({ role: "user", content });
      const watched = watchFailure(emitter);
      const reply = await agent.runAgentLoop(
        msgs,
        watched.emitter,
        {
          redactionMap,
          aperioSessionId: sessionId,
          providerSessionKey: `${agent.provider.name}:roundtable-${agentId}`,
        },
        getAbort,
        setAbort,
      );
      turns += 1;
      if (watched.failure && !aborted()) throw new Error(watched.failure);
      return foldReplyToPlainText(reply);
    };
    const primaryManifesto  = await _turn(primary,  aMessages, aEmitter, "primary");
    if (aborted()) return null;
    const verifierManifesto = await _turn(verifier, bMessages, bEmitter, "verifier");
    if (aborted()) return null;
    const path = writeRoundtableManifesto({ sessionId, userText, primaryManifesto, verifierManifesto, agents, verdict });
    return { primaryManifesto, verifierManifesto, path, turns };
  } catch (err) {
    logger.error(`[roundtable] manifesto generation failed: ${err.message}`);
    return null;
  }
}

function _emitAborted(emitter, rounds) {
  emitter.send({ type: "roundtable_aborted", rounds });
  return { agreed: false, rounds, interrupted: true };
}
