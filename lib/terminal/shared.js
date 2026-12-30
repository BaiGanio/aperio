import {
  R, BOLD, GRAY, GREEN, RED,
  clearScreen, updateHeaderReasoning, startSpinner, stopSpinner,
} from "../utils/chat-utils.js";
import { readCliPrefs, writeCliPrefs } from "../helpers/cliPrefs.js";
import {
  isClearCommand, isReasoningCommand, isHelpCommand, parseHelpTarget, isExamplesCommand,
  isLangCommand, isStatsCommand, isStatusCommand, isSessionsCommand, parseSaveWorkflowName,
} from "./commands.js";
import { printHelp, printHelpFor, printStatus, printSessions, resolveLang, handleLangCommand } from "./ui.js";
import {
  createPendingDecisions, planDecision,
  renderConfirmPending, renderInterrupts, renderInterruptDecided, renderPendingList,
} from "./confirm.js";
import { EN, fill, resolveStrings } from "./strings.js";
import { makeCliEmitter } from "../emitters/cliEmitter.js";

export function createTerminalView(initialReasoning) {
  return {
    showReasoning: initialReasoning,
    showStats: false,
    showExamples: readCliPrefs().examples,
    lang: resolveLang(),
  };
}

export function createDecisionInbox(strings = () => EN) {
  const pending = createPendingDecisions();
  let notice = "";

  function onDecisionEvent(msg) {
    if (msg.type === "action_confirm_pending") {
      pending.setConfirm(msg);
      notice += renderConfirmPending(pending.list()[0], strings());
      return;
    }
    if (msg.type === "interrupts") {
      pending.setInterrupts(msg.interrupts);
      const entries = pending.list();
      const durable = entries.filter(e => e.kind === "interrupt");
      notice += renderInterrupts(durable, entries.length - durable.length, strings());
      return;
    }
    notice += renderInterruptDecided(msg, strings());
  }

  function flush(out) {
    if (!notice) return;
    out(notice);
    notice = "";
  }

  return { pending, onDecisionEvent, flush };
}

export function createTurnEmitter({ onTurnDone, view, out, decisions, workflows, summaryOffer }) {
  return makeCliEmitter(
    onTurnDone,
    { stopSpinner, startSpinner, onDecisionEvent: decisions.onDecisionEvent, onWorkflowSuggestion: workflows.onWorkflowSuggestion, onSummaryOffered: summaryOffer.open },
    { showReasoning: view.showReasoning, showStats: view.showStats, strings: resolveStrings(view.lang), out },
  );
}

export function createWorkflowInbox() {
  let last = null;
  return {
    onWorkflowSuggestion(msg) { last = msg; },
    plan(cmd, out) {
      const title = parseSaveWorkflowName(cmd);
      if (!title) {
        out(`\n${GRAY}  usage: /save-workflow <name>   for example: /save-workflow add-notes${R}\n\n`);
        return null;
      }
      if (!last?.steps?.length) {
        out(`\n${GRAY}  nothing to save yet. First do a task with a few steps, then save it.${R}\n\n`);
        return null;
      }
      return { title, request: last.request ?? "", steps: last.steps };
    },
    clear() { last = null; },
  };
}

export function createSummaryOffer(strings = () => EN) {
  let waiting = false;
  return {
    open() { waiting = true; },
    answer(raw, { out, save, skip }) {
      if (!waiting) return false;
      waiting = false;
      if (/^y(es)?$/i.test(raw)) {
        save();
        return true;
      }
      out(`\n${GRAY}  ${strings().ev_summary_skipped}${R}\n\n`);
      if (!/^no?$/i.test(raw)) return false;
      skip();
      return true;
    },
  };
}

export function createTurnState(view) {
  const strings = () => resolveStrings(view.lang);
  return {
    strings,
    decisions: createDecisionInbox(strings),
    workflows: createWorkflowInbox(),
    modelSwitch: createModelSwitch(),
    summaryOffer: createSummaryOffer(strings),
  };
}

export const onOffLabel = (on) => (on ? `${GREEN}on${R}` : `${RED}off${R}`);

const settingLine = (name, on) => `\n${GRAY}  ${name}: ${onOffLabel(on)}${R}\n\n`;

export function runViewCommand(cmd, { view, out, proxy, version, onLang }) {
  if (isClearCommand(cmd)) {
    clearScreen();
    return true;
  }
  if (isReasoningCommand(cmd)) {
    view.showReasoning = !view.showReasoning;
    updateHeaderReasoning(view.showReasoning);
    out(settingLine("show thinking", view.showReasoning));
    return true;
  }
  if (isHelpCommand(cmd)) {
    const target = parseHelpTarget(cmd);
    if (target) printHelpFor(target, { proxy, lang: view.lang });
    else        printHelp({ proxy, showExamples: view.showExamples, lang: view.lang, version });
    return true;
  }
  if (isExamplesCommand(cmd)) {
    view.showExamples = !view.showExamples;
    writeCliPrefs({ ...readCliPrefs(), examples: view.showExamples });
    out(settingLine("examples", view.showExamples));
    return true;
  }
  if (isLangCommand(cmd)) {
    view.lang = handleLangCommand(cmd, view.lang);
    onLang(view.lang);
    return true;
  }
  if (isStatsCommand(cmd)) {
    view.showStats = !view.showStats;
    out(settingLine("stats", view.showStats));
    return true;
  }
  if (isStatusCommand(cmd)) {
    printStatus({ reasoning: view.showReasoning, stats: view.showStats, examples: view.showExamples, lang: view.lang });
    return true;
  }
  if (isSessionsCommand(cmd)) {
    printSessions();
    return true;
  }
  return false;
}

export function readInput(line) {
  const raw = line.trim();
  return { raw, cmd: raw.startsWith("/") ? raw.slice(1).trim() : "" };
}

export function parseModelCommand(cmd, out) {
  const parts = cmd.trim().split(/\s+/);
  if (parts.length < 3) {
    out(`\n${GRAY}  usage: /model <provider> <name>${R}\n  e.g. /model llamacpp Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M\n       /model anthropic claude-haiku-4-5-20251001\n\n`);
    return null;
  }
  const [, provider, ...rest] = parts;
  return { provider, model: rest.join(" ") };
}

export function createModelSwitch() {
  let waiting = null;
  return {
    ask(choice) { waiting = choice; },
    read(cmd, out) {
      const words = cmd.trim().toLowerCase().split(/\s+/);
      if (waiting && words.length === 2 && ["new", "keep"].includes(words[1])) {
        const choice = { ...waiting, history: words[1] };
        waiting = null;
        return choice;
      }
      waiting = parseModelCommand(cmd, out);
      return waiting;
    },
  };
}

export function planDecisionCommand(pending, cmd, out, S = EN) {
  const plan = planDecision(pending, cmd, S);
  if (plan.action === "list") {
    out(renderPendingList(pending.list(), S));
    return null;
  }
  if (plan.action === "error") {
    out(`\n${RED}  ✖ ${plan.message}${R}\n\n`);
    return null;
  }
  return plan;
}

export const rejectedLine = (tool, S = EN) => `\n${GRAY}  ✕ ${fill(S.confirm_rejected, { tool })}${R}\n\n`;

export const queuedLine = (att) =>
  `\n${GREEN}  📎 queued: ${att.name} (${att.sizeKb} KB) — will be sent with your next message${R}\n\n`;

export function unknownCommandLine(cmd) {
  const [name = "", ...rest] = cmd.split(/\s+/);
  if (/^(help|\?)$/i.test(name) && rest.length) {
    return `\n${GRAY}  no help page for ${R}${BOLD}${rest.join(" ")}${R}${GRAY} — type ${R}${BOLD}/help${R}${GRAY} for the full list${R}\n\n`;
  }
  return `\n${GRAY}  unknown command: ${R}${BOLD}/${name}${R}${GRAY} — type ${R}${BOLD}/help${R}${GRAY} for the full list${R}\n\n`;
}
