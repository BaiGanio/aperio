import { WebSocket } from "ws";
import { createInterface } from "readline";
import { createRequire } from "module";
import { dirname, resolve as resolvePath } from "path";
import { fileURLToPath } from "url";
import {
  R, DIM, GRAY, GREEN, RED, YELLOW,
  RESET_SCROLL,
  initHeader, updateHeaderModel, updateHeaderLang, updateHeaderStorage,
  startSpinner, stopSpinner,
  printQ, QUESTION_PROMPT,
  printMemories,
} from "../utils/chat-utils.js";
import { setTerminalOutput } from "../utils/terminalOutput.js";
import {
  isExitCommand, isMemoriesCommand, isSelfCommand, isRestartCommand, isConfigCommand,
  isSummarizeCommand, isHandoffCommand, isResumeCommand, isModelCommand, isForgetCommand, isSaveWorkflowCommand,
  isAttachCommand, isDiscussCommand,
} from "./commands.js";
import { printWelcome, printConfig, saveLang } from "./ui.js";
import { readAttachment } from "./attachments.js";
import { attachmentMaxCount } from "../helpers/attachmentLimits.js";
import { buildDecisionMessage, isDecisionCommand } from "./confirm.js";
import {
  createTerminalView, createTurnState, createTurnEmitter, readInput, runViewCommand, planDecisionCommand,
  onOffLabel, rejectedLine, queuedLine, unknownCommandLine,
} from "./shared.js";
import { restartProcess, slashCompleter } from "./signals.js";
import { state } from "./state.js";

const require = createRequire(import.meta.url);
const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "../..");
const { version } = require(resolvePath(ROOT, "package.json"));

export function proxyModelVar(provider) {
  const p = (provider || "").toLowerCase();
  if (p === "llamacpp") return "LLAMACPP_MODEL";
  if (p === "deepseek") return "DEEPSEEK_MODEL";
  if (p === "gemini")   return "GEMINI_MODEL";
  if (p === "codex")    return "CODEX_MODEL";
  return "ANTHROPIC_MODEL";
}

export async function runProxy(port, initialReasoning, deps = {}) {
  const stdin  = deps.stdin  ?? process.stdin;
  const stdout = deps.stdout ?? process.stdout;
  const out = (text) => stdout.write(text);
  setTerminalOutput(stdout);

  const view = createTerminalView(initialReasoning);
  const rl = createInterface({ input: stdin, output: stdout, prompt: QUESTION_PROMPT, completer: slashCompleter });

  let ws;
  let _intentionalClose    = false;
  let _reconnectTimer      = null;
  let pendingMemories      = false;
  let pendingSelf          = false;
  let pendingDelete        = null;
  let pendingAttachments   = [];
  let roundtableMode       = false;
  let _connectedPrinted    = false;
  let sessionId            = null;
  let currentEmitter;
  let turnInFlight = false;
  let awaitingLine = false;
  let roundtableAvailable = false;
  let roundtableReason    = null;

  const { strings, decisions, workflows, modelSwitch, summaryOffer } = createTurnState(view);
  const { pending } = decisions;

  const makeEmitter = () => createTurnEmitter({ onTurnDone: promptUser, view, out, decisions, workflows, summaryOffer });

  state.proxySafeSend = safeSend;

  function connect() {
    ws = new WebSocket(`ws://localhost:${port}`);

    ws.on("open", () => {
      clearTimeout(_reconnectTimer);
      if (!_connectedPrinted) {
        _connectedPrinted = true;
        stopSpinner();
        out(`\n${DIM}  [connected to Aperio v${version}]${R}\n`);
        startSpinner(strings().spin_waking);
      }
      if (sessionId) ws.send(JSON.stringify({ type: "restore_session", id: sessionId }));
      ws.send(JSON.stringify({ type: "init", lang: view.lang, terminal: true }));
    });

    ws.on("close", () => {
      if (_intentionalClose) { out(RESET_SCROLL); process.exit(0); return; }
      stopSpinner();
      state.proxyWaiting = false;
      turnInFlight = false;
      out(`\n${GRAY}  ⟳ disconnected — reconnecting…${R}\n`);
      _reconnectTimer = setTimeout(connect, 1500);
    });

    ws.on("error", () => {});

    ws.on("message", data => {
      const msg = JSON.parse(data.toString());

      if (msg.type === "session_created" || msg.type === "session_resumed") sessionId = msg.id;
      if (msg.type === "provider") {
        updateHeaderModel(`${msg.name} (${msg.model})`);
        updateHeaderStorage(msg.db);
        if ("roundtableAvailable" in msg) {
          roundtableAvailable = msg.roundtableAvailable === true;
          roundtableReason    = msg.roundtableReason ?? null;
        }
        if (!roundtableAvailable && roundtableMode) {
          roundtableMode = false;
          out(`\n${GRAY}  discuss mode: ${R}${RED}off${R}${GRAY} — ${roundtableReason || "round table is unavailable on this provider"}${R}\n`);
        }
        return;
      }
      if (msg.type === "setting_applied") {
        if (msg.setting === "language") {
          view.lang = saveLang(msg.value);
          updateHeaderLang(view.lang);
        }
        return;
      }
      if (msg.type === "switch_needs_choice") modelSwitch.ask({ provider: msg.provider, model: msg.model });
      if (msg.type === "memories" && pendingMemories) {
        pendingMemories = false;
        stopSpinner();
        printMemories(msg.memories);
        promptUser();
        return;
      }
      if (msg.type === "self_memories" && pendingSelf) {
        pendingSelf = false;
        stopSpinner();
        printMemories(msg.memories);
        promptUser();
        return;
      }
      if (msg.type === "deleted" && pendingDelete) {
        pendingDelete = null;
        out(`\n${GREEN}  ✓ memory deleted${R}\n\n`);
        promptUser();
        return;
      }
      if (msg.type === "stream_end") {
        state.proxyWaiting = false;
      }
      if (msg.type === "turn_complete" || msg.type === "error") turnInFlight = false;
      currentEmitter.send(msg);
    });
  }

  function dropSocket() {
    _intentionalClose = true;
    state.proxySafeSend = null;
    clearTimeout(_reconnectTimer);
    if (ws) {
      try { ws.removeAllListeners(); ws.close(); } catch { /* already gone */ }
    }
  }

  function close() {
    dropSocket();
    stopSpinner();
    try { rl.close(); } catch { /* already closed */ }
  }

  const pmv = proxyModelVar(process.env.AI_PROVIDER);
  initHeader(`proxy :${port}`, `${process.env.AI_PROVIDER} (${process.env[pmv]})`, view.showReasoning, view.lang);
  printWelcome({ showExamples: view.showExamples, lang: view.lang });
  startSpinner(strings().spin_waking);
  currentEmitter = makeEmitter();
  connect();

  function safeSend(obj) {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  async function queueAttachment(filePath) {
    const max = attachmentMaxCount();
    if (pendingAttachments.length >= max) {
      out(`\n${RED}  ✖ already holding ${max} attachments (the limit) — send your message to clear the queue${R}\n\n`);
      promptUser();
      return;
    }
    try {
      const att = await readAttachment(filePath);
      if (att.error) {
        out(`\n${RED}  ✖ ${att.error}${R}\n\n`);
      } else {
        pendingAttachments.push(att);
        out(queuedLine(att));
      }
    } catch (e) {
      out(`\n${RED}  ✖ could not read ${filePath}: ${e.message}${R}\n\n`);
    }
    promptUser();
  }

  function waitFor(spinnerLabel, message) {
    state.proxyWaiting = true;
    startSpinner(spinnerLabel);
    safeSend(message);
  }

  function promptUser() {
    if (turnInFlight) return;
    state.proxyWaiting = false;
    currentEmitter = makeEmitter();
    decisions.flush(out);
    printQ();
    if (awaitingLine) return;
    awaitingLine = true;

    rl.once("line", line => {
      awaitingLine = false;
      const { raw, cmd } = readInput(line);
      if (!raw) { promptUser(); return; }

      const answered = summaryOffer.answer(raw, {
        out,
        save: () => waitFor(strings().spin_saving, { type: "save_summary", accepted: true }),
        skip: () => { safeSend({ type: "save_summary", accepted: false }); promptUser(); },
      });
      if (answered) return;

      if (isExitCommand(cmd)) {
        _intentionalClose = true;
        state.proxySafeSend = null;
        out(RESET_SCROLL);
        out(`${GRAY}  bye${R}\n`);
        process.exit(0);
      }

      const onLang = (lang) => {
        updateHeaderLang(lang);
        safeSend({ type: "set_lang", lang });
      };
      if (runViewCommand(cmd, { view, out, proxy: true, version, onLang })) {
        promptUser();
        return;
      }

      if (isMemoriesCommand(cmd)) {
        pendingMemories = true;
        safeSend({ type: "get_memories" });
        return;
      }

      if (isSelfCommand(cmd)) {
        pendingSelf = true;
        safeSend({ type: "get_self_memories" });
        return;
      }

      if (isRestartCommand(cmd)) {
        restartProcess({ rl, beforeSpawn: dropSocket });
        return;
      }

      if (isConfigCommand(cmd)) {
        printConfig({ port }).then(() => promptUser());
        return;
      }

      if (isSummarizeCommand(cmd)) {
        waitFor(strings().spin_summarizing, { type: "summarize" });
        return;
      }

      if (isHandoffCommand(cmd)) {
        const focus = cmd.replace(/^handoff\s*/i, "").trim();
        waitFor(strings().spin_handoff, { type: "handoff", focus: focus || undefined });
        return;
      }

      if (isResumeCommand(cmd)) {
        const id = cmd.replace(/^resume\s+/i, "").trim();
        waitFor(strings().spin_resuming, { type: "resume_session", id });
        return;
      }

      if (isModelCommand(cmd)) {
        const choice = modelSwitch.read(cmd, out);
        if (choice) safeSend({ type: "switch_model", ...choice });
        promptUser();
        return;
      }

      if (isForgetCommand(cmd)) {
        const id = cmd.replace(/^forget\s+/, "").trim();
        pendingDelete = id;
        safeSend({ type: "delete_memory", id });
        return;
      }

      if (isSaveWorkflowCommand(cmd)) {
        const workflow = workflows.plan(cmd, out);
        if (!workflow) { promptUser(); return; }
        workflows.clear();
        waitFor(strings().spin_saving, { type: "save_workflow", ...workflow });
        return;
      }

      if (isDecisionCommand(cmd)) {
        const plan = planDecisionCommand(pending, cmd, out, strings());
        if (!plan) { promptUser(); return; }
        const { entry, decision } = plan;
        pending.remove(entry);
        const message = buildDecisionMessage(plan);
        if (!message) {
          out(rejectedLine(entry.tool, strings()));
          promptUser();
          return;
        }
        turnInFlight = true;
        waitFor(decision === "reject" ? strings().spin_rejecting : strings().spin_applying, message);
        return;
      }

      if (isAttachCommand(cmd)) {
        queueAttachment(cmd.replace(/^attach\s+/i, "").trim());
        return;
      }

      if (isDiscussCommand(cmd)) {
        const arg = cmd.trim().split(/\s+/)[1]?.toLowerCase();
        const want = arg === "on" ? true : arg === "off" ? false : !roundtableMode;
        if (want && !roundtableAvailable) {
          out(
            `\n${YELLOW}  ⚠ round table is unavailable:${R} ${GRAY}${roundtableReason || "the server has no second agent configured"}${R}\n` +
            `${DIM}  Configure a verifier model in Settings → Provider & Models, then try again.${R}\n\n`
          );
          promptUser();
          return;
        }
        roundtableMode = want;
        out(`\n${GRAY}  discuss mode: ${onOffLabel(roundtableMode)}${R}${roundtableMode ? `\n${DIM}  Next messages will use two-agent deliberation.${R}` : ""}\n\n`);
        promptUser();
        return;
      }

      if (raw.startsWith("/")) {
        out(unknownCommandLine(cmd));
        promptUser();
        return;
      }

      const chatPayload = { type: "chat", text: raw };
      if (pendingAttachments.length > 0) {
        chatPayload.attachments = pendingAttachments.map(a => ({ name: a.name, data: a.data, type: a.type }));
        pendingAttachments = [];
      }
      if (roundtableMode) chatPayload.roundtable = true;
      turnInFlight = true;
      waitFor(undefined, chatPayload);
    });
  }

  return { close };
}
