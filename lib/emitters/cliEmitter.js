
import { setHeaderCtxPct } from "../utils/chat-utils.js";
import {
  toConfirmEntry, toInterruptEntries,
  renderConfirmPending, renderInterrupts, renderInterruptDecided,
} from "../terminal/confirm.js";
import { EN, fill } from "../terminal/strings.js";
import { createEmphasize } from "emphasize";
import javascript from "highlight.js/lib/languages/javascript";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import sql from "highlight.js/lib/languages/sql";

// Capped grammar set — keeps the loaded language footprint small. Fence
// languages outside this set (and their hljs aliases js/py/sh/html) fall back
// to plain rendering. `xml` covers HTML.
const emphasize = createEmphasize({ javascript, python, bash, json, xml, css, sql });

export function makeCliEmitter(onTurnDone, hooks = {}, options = {}) {
  const {
    stopSpinner = () => {},
    startSpinner = () => {},
    onDecisionEvent = null,
    onWorkflowSuggestion = null,
  } = hooks;
  const { showReasoning = false, showStats = false, strings: S = EN, out = (s) => process.stdout.write(s) } = options;
  const live = options.live ?? Boolean(process.stdout.isTTY);
  const columns = () => options.columns || process.stdout.columns || 80;

  const R       = "\x1b[0m";
  const BOLD    = "\x1b[1m";
  const DIM     = "\x1b[2m";
  const ITALIC  = "\x1b[3m";
  const CYAN    = "\x1b[36m";
  const GRAY    = "\x1b[90m";
  const GREEN   = "\x1b[32m";
  const RED     = "\x1b[31m";
  const YELLOW  = "\x1b[33m";
  const MAGENTA = "\x1b[35m";
  const BLUE    = "\x1b[34m";
  const BG_CODE = "\x1b[48;5;236m";

  function renderCodeLine(line, lang) {
    const key = lang.toLowerCase();
    const body = key && emphasize.registered(key) ? emphasize.highlight(key, line).value : `${CYAN}${line}`;
    return `${GRAY}│${R} ${body}${R}`;
  }

  function numberedSteps(steps = []) {
    return steps.map((s, i) => `${GRAY}    ${i + 1}. ${s}${R}\n`).join("");
  }

  function renderInline(line) {
    const h3 = line.match(/^### (.+)/);
    const h2 = line.match(/^## (.+)/);
    const h1 = line.match(/^# (.+)/);
    if (h1) return `\n${BOLD}${CYAN}${h1[1]}${R}`;
    if (h2) return `\n${BOLD}${h2[1]}${R}`;
    if (h3) return `${BOLD}${DIM}${h3[1]}${R}`;
    if (/^[-*_]{3,}$/.test(line.trim())) return `${GRAY}${"─".repeat(48)}${R}`;
    return line
      .replace(/^(\s*)([-*+]) /, (_, sp) => `${sp}${CYAN}•${R} `)
      .replace(/^(\s*)(\d+)\. /, (_, sp, n) => `${sp}${DIM}${n}.${R} `)
      .replace(/\*{3}(.+?)\*{3}/g, `${BOLD}${ITALIC}$1${R}`)
      .replace(/\*{2}(.+?)\*{2}/g, `${BOLD}$1${R}`)
      .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, `${ITALIC}$1${R}`)
      .replace(/(?<!_)_(?!_)(.+?)(?<!_)_(?!_)/g, `${ITALIC}$1${R}`)
      .replace(/~~(.+?)~~/g, `${DIM}$1${R}`)
      .replace(/`([^`]+)`/g, `${BG_CODE}${YELLOW} $1 ${R}`);
  }

  function markdownLines() {
    let inFence = false;
    let lang = "";
    return {
      render(line) {
        const fence = line.match(/^(`{3,})([\w+-]*)/);
        if (fence && !inFence) {
          inFence = true;
          lang = fence[2] || "";
          return `${GRAY}┌─${lang ? ` ${DIM}${lang}${R}` : ""}`;
        }
        if (fence) {
          inFence = false;
          return `${GRAY}└─${R}`;
        }
        return inFence ? renderCodeLine(line, lang) : renderInline(line);
      },
      finish() {
        if (!inFence) return null;
        inFence = false;
        return `${GRAY}└─${R}`;
      },
    };
  }

  function renderMarkdown(text) {
    const md = markdownLines();
    const lines = text.split("\n").map((line) => md.render(line));
    const tail = md.finish();
    if (tail) lines.push(tail);
    return lines.join("\n");
  }

  const TOOL_META = {
    recall:              { icon: "⟳", label: S.tool_recall,   color: BLUE    },
    remember:            { icon: "✦", label: S.tool_remember, color: GREEN   },
    backfill_embeddings: { icon: "⟳", label: S.tool_backfill, color: GRAY    },
    deduplicate_memories:{ icon: "⟳", label: S.tool_dedup,    color: GRAY    },
    forget:              { icon: "✕", label: S.tool_forget,   color: RED     },
  };

  function toolBadge(name) {
    const meta  = TOOL_META[name] || { icon: "◆", label: name, color: MAGENTA };
    return `${meta.color}${meta.icon} ${meta.label}${GRAY}…${R}`;
  }

  let inReasoning   = false;
  let turnStartMs   = null;
  let currentAgent  = null;
  let held          = "";
  let pending       = "";
  let md            = null;
  let partialRows   = 0;
  let streamedRows  = 0;
  let heldBlanks    = 0;

  function rowsOf(text) {
    const width = Math.max(1, columns());
    return text.split("\n").reduce((sum, piece) => {
      const visible = piece.replace(/\x1b\[[0-9;]*m/g, "").length;
      return sum + Math.max(1, Math.ceil(visible / width));
    }, 0);
  }

  function answerLabel() {
    if (currentAgent === "verifier") return `${MAGENTA}${BOLD}β:${R}`;
    if (currentAgent) return `${CYAN}${BOLD}α:${R}`;
    return `${CYAN}${BOLD}Aperio${R}`;
  }

  function clearPartial() {
    if (!partialRows) return;
    out(`\r${partialRows > 1 ? `\x1b[${partialRows - 1}A` : ""}\x1b[J`);
    partialRows = 0;
  }

  function emitLine(raw) {
    const rendered = md.render(raw);
    if (rendered === "") {
      heldBlanks++;
      return;
    }
    out("\n".repeat(heldBlanks) + rendered + "\n");
    streamedRows += heldBlanks + rowsOf(rendered);
    heldBlanks = 0;
  }

  function feed(text) {
    const segments = text.split("\n");
    const rest = segments.pop();
    for (const segment of segments) {
      clearPartial();
      emitLine(pending + segment);
      pending = "";
    }
    pending += rest;
    if (live && rest) {
      out(rest);
      partialRows = rowsOf(pending);
    }
  }

  function openAnswer() {
    stopSpinner();
    out(`\n${answerLabel()}\n`);
    md = markdownLines();
    streamedRows = 2;
  }

  function finishAnswer() {
    clearPartial();
    if (pending) emitLine(pending);
    const tail = md.finish();
    if (tail) out(tail + "\n");
  }

  function resetAnswer() {
    held = "";
    pending = "";
    md = null;
    partialRows = 0;
    streamedRows = 0;
    heldBlanks = 0;
  }

  return {
    send(msg) {
      switch (msg.type) {

        case "stream_start":
          turnStartMs = Date.now();
          break;

        case "tool":
          stopSpinner();
          if (md) {
            finishAnswer();
            resetAnswer();
          }
          out(`\n  ${toolBadge(msg.name)}\n`);
          startSpinner(S.spin_working);
          break;

        case "reasoning_start":
          if (showReasoning) {
            stopSpinner();
            out(`\n${GRAY}╭─ ${S.spin_thinking} ${"─".repeat(34)}╮${R}\n`);
            inReasoning = true;
          }
          break;

        case "reasoning_token":
          if (showReasoning && inReasoning)
            out(`${GRAY}${msg.text}${R}`);
          break;

        case "reasoning_done":
          if (inReasoning) {
            if (showReasoning) out(`\n${GRAY}╰${"─".repeat(46)}╯${R}\n`);
            inReasoning = false;
            startSpinner(S.spin_writing);
          }
          break;

        case "token":
          if (md) {
            feed(msg.text);
            break;
          }
          held += msg.text;
          if (!held.trim()) {
            if (!inReasoning) startSpinner(S.spin_writing);
            break;
          }
          openAnswer();
          feed(held.replace(/^\s*\n/, ""));
          held = "";
          break;

        case "retract":
          if (md && live) out(`\r\x1b[${streamedRows + Math.max(0, partialRows - 1)}A\x1b[J`);
          resetAnswer();
          break;

        case "stream_end": {
          if (md) {
            finishAnswer();
            if (showStats && msg.usage) {
              const { input_tokens: inn = 0, output_tokens: outTokens = 0, thinking_tokens: keptThink = 0, discarded_thinking_tokens: discardedThink = 0 } = msg.usage;
              const think = keptThink + discardedThink;
              const elapsed = turnStartMs ? ((Date.now() - turnStartMs) / 1000).toFixed(1) : null;
              const parts = [
                inn        ? `${inn.toLocaleString()} ${S.stat_in}`        : null,
                outTokens  ? `${outTokens.toLocaleString()} ${S.stat_out}` : null,
                think      ? `${think.toLocaleString()} ${S.stat_think}`   : null,
                elapsed ? `${elapsed}s` : null,
              ].filter(Boolean);
              if (parts.length) out(`${GRAY}  [${parts.join(" · ")}]${R}\n`);
            }
            out("\n");
            turnStartMs = null;
          } else {
            stopSpinner();
            startSpinner(S.spin_working);
          }
          resetAnswer();
          inReasoning = false;
          if (!msg.agent_id) onTurnDone();
          break;
        }

        case "thinking":
          if (!md) startSpinner("thinking");
          break;

        case "slow_local_turn_detected":
          out(
            `\n${YELLOW}🐢 ${fill(S.ev_slow, { model: msg.model, tps: msg.genTps })} ${msg.hint || S.ev_slow_hint}${R}\n`
          );
          break;

        case "error":
          stopSpinner();
          clearPartial();
          resetAnswer();
          out(`\n${RED}✖ ${S.ev_error}: ${msg.text}${R}\n\n`);
          onTurnDone();
          break;

        case "tool_repeat_break":
          out(
            `\n${YELLOW}⟲ ${fill(S.ev_repeat, { model: msg.model, n: msg.repeats })}${R}\n`
          );
          break;

        case "tool_step_limit":
          out(
            `\n${YELLOW}⟲ ${fill(S.ev_steps, { model: msg.model, n: msg.steps, limit: msg.limit })}${R}\n`
          );
          break;

        case "tool_budget_exhausted":
          stopSpinner();
          out(
            `\n${RED}✖ ${S.ev_budget}${R} ${GRAY}(${fill(S.ev_failures, { n: msg.count })} — ${(msg.kinds || []).join(", ")})${R}\n`
          );
          break;

        case "generated_file":
          stopSpinner();
          out(
            `\n${GREEN}↓ ${S.ev_generated}:${R} ${msg.filename}${msg.sizeKb ? ` ${GRAY}(${msg.sizeKb} KB)${R}` : ""}\n`
          );
          break;

        case "action_confirm_pending":
          stopSpinner();
          if (onDecisionEvent) onDecisionEvent(msg);
          else out(renderConfirmPending(toConfirmEntry(msg), S));
          break;

        case "interrupts":
          if (onDecisionEvent) onDecisionEvent(msg);
          else out(renderInterrupts(toInterruptEntries(msg.interrupts), 0, S));
          break;

        case "interrupt_decided":
          stopSpinner();
          if (onDecisionEvent) onDecisionEvent(msg);
          else out(renderInterruptDecided(msg, S));
          break;

        case "context_trimmed":
          setHeaderCtxPct(msg.pct);
          out(
            `\n${GRAY}✂ ${fill(S.ev_trimmed, { n: msg.dropped, pct: msg.pct })}${R}\n`
          );
          break;

        case "context_warning":
          setHeaderCtxPct(msg.pct);
          out(
            `\n${YELLOW}⚠ ${fill(S.ev_ctx_used, { pct: msg.pct })}${R}\n`
          );
          break;

        case "context_handoff_suggested":
          out(
            `\n${YELLOW}⟳ ${fill(S.ev_ctx_handoff, { pct: msg.pct })}${R}\n`
          );
          break;

        case "context_summarize_suggested":
          out(
            `\n${YELLOW}⚡ ${fill(S.ev_ctx_summarize, { pct: msg.pct })}${R}\n`
          );
          break;

        case "tool_start":
          out(
            `\n  ${GRAY}[${msg.seq}] ${MAGENTA}▶ ${msg.name}${R}${msg.arg ? `  ${DIM}${msg.arg}${R}` : ""}\n`
          );
          break;

        case "tool_result": {
          const ms   = msg.ms != null ? ` ${GRAY}${msg.ms}ms${R}` : "";
          const icon = msg.ok ? `${GREEN}✓${R}` : `${RED}✗${R}`;
          const summ = msg.summary ? `  ${DIM}${msg.summary}${R}` : "";
          out(`  ${GRAY}[${msg.seq}]${R} ${icon} ${msg.name}${ms}${summ}\n`);
          break;
        }

        case "skills_matched": {
          const names = (msg.skills || []).map(s => s.name || s).join(", ");
          if (names) out(`\n${GRAY}  ⚡ ${S.ev_skills}: ${names}${R}\n`);
          break;
        }

        case "recall_result":
          if (msg.text) out(`\n${BLUE}  ⟳ ${S.ev_recalled}:${R} ${DIM}${msg.text}${R}\n`);
          break;

        case "ttl_chip":
          out(
            `\n${GRAY}  ⏱ ${fill(S.ev_ttl, { title: msg.title, date: msg.expires_at })}${R}\n`
          );
          break;

        case "context_summarized":
          stopSpinner();
          if (msg.ok) {
            out(`\n${GREEN}  ✓ ${msg.saved ? S.ev_summarized_saved : S.ev_summarized}${R}\n\n`);
          } else {
            out(`\n${YELLOW}  ⚠ ${S.ev_summarize_failed}: ${msg.reason}${R}\n\n`);
          }
          onTurnDone();
          break;

        case "handoff_written":
          stopSpinner();
          if (msg.ok) {
            out(`\n${GREEN}  ✓ ${S.ev_handoff}:${R} ${msg.path}\n\n`);
          } else {
            out(`\n${YELLOW}  ⚠ ${S.ev_handoff_failed}: ${msg.reason}${R}\n\n`);
          }
          onTurnDone();
          break;

        case "suggestions_saved":
          out(
            `\n${GRAY}  ✦ ${fill(S.ev_suggestions, { saved: msg.saved, total: msg.total })}${R}\n`
          );
          break;

        case "workflow_suggestion": {
          if (onWorkflowSuggestion) onWorkflowSuggestion(msg);
          const chain = (msg.steps?.length ? msg.steps.map(s => s.split(" ")[0]) : msg.names || []).join(" → ");
          out(
            `\n${GREEN}  ⚡ ${S.ev_wf_found}: ${chain}${R}\n` +
            `${GRAY}     ${S.ev_wf_offer} /save-workflow <name>${R}\n`
          );
          break;
        }

        case "turn_complete":
          stopSpinner();
          onTurnDone();
          break;

        case "plan_created":
        case "plan_step":
        case "plan_drift":
          break;

        case "workflow_replay":
          out(`\n${GREEN}  ⚡ ${fill(S.ev_wf_follow, { title: msg.title })}${R}\n${numberedSteps(msg.steps)}`);
          break;

        case "workflow_saved":
          stopSpinner();
          out(`\n${GREEN}  ✓ ${fill(S.ev_wf_saved, { title: msg.title })}${R}\n${numberedSteps(msg.steps)}${GRAY}  ${S.ev_wf_next}${R}\n\n`);
          onTurnDone();
          break;

        case "startup_breakdown": {
          const skillNames = (msg.skills || []).map(s => s.name).join(", ");
          const parts = [`${S.ev_identity}: ~${msg.identity}t`];
          if (skillNames) parts.push(`${S.ev_skills}: ${skillNames}`);
          out(`${GRAY}  [${parts.join(" · ")}]${R}\n`);
          break;
        }

        case "session_created":
        case "session_resumed":
        case "paths_updated":
          break;

        case "roundtable_phase": {
          const PHASE_LABEL = { answer: S.ev_rt_answer, review: S.ev_rt_review, revise: S.ev_rt_revise };
          const label = PHASE_LABEL[msg.phase] ?? msg.phase;
          const agent = msg.agent_id === "verifier" ? `${MAGENTA}β${R}` : `${CYAN}α${R}`;
          currentAgent = msg.agent_id ?? null;
          out(`\n${GRAY}[${"─".repeat(4)} ${label} — ${agent} ${"─".repeat(4)}]${R}\n`);
          break;
        }

        case "roundtable_agreed":
          stopSpinner();
          currentAgent = null;
          out(`\n${GREEN}${BOLD}✓ ${S.ev_rt_agreed}${R} ${GRAY}(${fill(S.ev_rt_turns, { n: msg.rounds })})${R}\n`);
          onTurnDone();
          break;

        case "roundtable_no_agreement": {
          stopSpinner();
          currentAgent = null;
          out(`\n${YELLOW}${BOLD}⚠ ${S.ev_rt_no_agreement}${R} ${GRAY}(${fill(S.ev_rt_turns, { n: msg.rounds })})${R}\n`);
          for (const pos of (msg.positions ?? [])) {
            const label = pos.agent_id === "verifier" ? `${MAGENTA}β${R}` : `${CYAN}α${R}`;
            if (pos.text) out(`\n${label}\n${renderMarkdown(pos.text.trimEnd())}\n`);
          }
          out("\n");
          onTurnDone();
          break;
        }

        case "roundtable_error":
          stopSpinner();
          out(
            `\n${RED}✖ ${fill(S.ev_rt_failed, { agent: msg.agent_id })} (${msg.phase}): ${msg.message}${R}\n`
          );
          onTurnDone();
          break;

        case "roundtable_aborted":
          stopSpinner();
          currentAgent = null;
          out(`\n${GRAY}↩ ${S.ev_rt_aborted} (${fill(S.ev_rt_turns, { n: msg.rounds })})${R}\n\n`);
          onTurnDone();
          break;

        case "switch_needs_choice":
          out(`\n${GRAY}  ${fill(S.ev_switch_question, { model: msg.model })}${R}\n\n`);
          break;

        case "status":
        case "provider":
        case "memories":
        case "deleted":
          break;

        default:
          out(`${GRAY}  [event: ${msg.type}]${R}\n`);
          break;
      }
    },
  };
}