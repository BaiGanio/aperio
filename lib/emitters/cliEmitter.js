
import { setHeaderCtxPct } from "../utils/chat-utils.js";
import {
  toConfirmEntry, toInterruptEntries,
  renderConfirmPending, renderInterrupts, renderInterruptDecided,
} from "../terminal/confirm.js";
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

/**
 * CLI emitter — used by scripts/chat.js.
 *
 * Design goals:
 *   • Answer is the star — printed as "A: <text>" with no preamble clutter
 *   • Tool use is a single dim line, not a banner
 *   • Reasoning is optional and gated by showReasoning flag
 *   • Spinner stops cleanly before any text lands on screen
 *   • All debug noise stays on stderr, never touches stdout
 *
 * @param {function} onTurnDone    - Called when stream_end arrives
 * @param {object}   hooks         - { stopSpinner, startSpinner, onDecisionEvent, onWorkflowSuggestion }
 * @param {object}   options       - { showReasoning, showStats, out }
 */
export function makeCliEmitter(onTurnDone, hooks = {}, options = {}) {
  const {
    stopSpinner = () => {},
    startSpinner = () => {},
    // Confirmation/interrupt events (#539, P1) are routed, not just printed:
    // what is awaiting a decision has to outlive this emitter, because the
    // terminal clients build a fresh one for every prompt. The client owns that
    // state and does its own numbered rendering; see lib/terminal/confirm.js.
    // Without a hook the events are still shown in full — a caller that cannot
    // answer them must not reduce a pending write to an unknown-event line.
    onDecisionEvent = null,
    onWorkflowSuggestion = null,
  } = hooks;
  const { showReasoning = false, showStats = false, out = (s) => process.stdout.write(s) } = options;

  // ── ANSI palette ────────────────────────────────────────────────────────────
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
  const BG_CODE = "\x1b[48;5;236m"; // dark bg for inline code

  // ── Markdown → ANSI renderer ────────────────────────────────────────────────
  // Called once on the complete answer buffer at stream_end.
  // Render a buffered code block: syntax-highlight when the language is in the
  // capped set, else fall back to flat cyan. Line count is preserved so the
  // gutter wraps each line cleanly.
  function flushCode(out, codeLines, lang) {
    const key = lang.toLowerCase();
    let rendered;
    if (key && emphasize.registered(key)) {
      rendered = emphasize.highlight(key, codeLines.join("\n")).value.split("\n");
    } else {
      rendered = codeLines.map(l => `${CYAN}${l}`);
    }
    for (const l of rendered) out.push(`${GRAY}│${R} ${l}${R}`);
  }

  function numberedSteps(steps = []) {
    return steps.map((s, i) => `${GRAY}    ${i + 1}. ${s}${R}\n`).join("");
  }

  function renderMarkdown(text) {
    const lines  = text.split("\n");
    const out    = [];
    let inFence  = false;
    let lang     = "";
    let codeBuf  = [];

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];

      // ── fenced code blocks ─────────────────────────────────────────────
      const fenceMatch = line.match(/^(`{3,})([\w+-]*)/);
      if (fenceMatch) {
        if (!inFence) {
          inFence = true;
          lang    = fenceMatch[2] || "";
          codeBuf = [];
          const badge = lang ? ` ${DIM}${lang}${R}` : "";
          out.push(`${GRAY}┌─${badge}`);
        } else {
          inFence = false;
          flushCode(out, codeBuf, lang);
          out.push(`${GRAY}└─${R}`);
        }
        continue;
      }

      if (inFence) {
        codeBuf.push(line);
        continue;
      }

      // ── headings ───────────────────────────────────────────────────────
      const h3 = line.match(/^### (.+)/);
      const h2 = line.match(/^## (.+)/);
      const h1 = line.match(/^# (.+)/);
      if (h1) { out.push(`\n${BOLD}${CYAN}${h1[1]}${R}`); continue; }
      if (h2) { out.push(`\n${BOLD}${h2[1]}${R}`); continue; }
      if (h3) { out.push(`${BOLD}${DIM}${h3[1]}${R}`); continue; }

      // ── horizontal rule ────────────────────────────────────────────────
      if (/^[-*_]{3,}$/.test(line.trim())) {
        out.push(`${GRAY}${"─".repeat(48)}${R}`);
        continue;
      }

      // ── bullet / numbered list ─────────────────────────────────────────
      line = line.replace(/^(\s*)([-*+]) /, (_, sp, bullet) => `${sp}${CYAN}•${R} `);
      line = line.replace(/^(\s*)(\d+)\. /,  (_, sp, n)     => `${sp}${DIM}${n}.${R} `);

      // ── inline styles ──────────────────────────────────────────────────
      // Bold+italic  ***text***
      line = line.replace(/\*{3}(.+?)\*{3}/g, `${BOLD}${ITALIC}$1${R}`);
      // Bold         **text**
      line = line.replace(/\*{2}(.+?)\*{2}/g, `${BOLD}$1${R}`);
      // Italic       *text* or _text_
      line = line.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, `${ITALIC}$1${R}`);
      line = line.replace(/(?<!_)_(?!_)(.+?)(?<!_)_(?!_)/g,       `${ITALIC}$1${R}`);
      // Strikethrough ~~text~~
      line = line.replace(/~~(.+?)~~/g, `${DIM}$1${R}`);
      // Inline code  `code`
      line = line.replace(/`([^`]+)`/g, `${BG_CODE}${YELLOW} $1 ${R}`);

      out.push(line);
    }

    // close any unclosed fence gracefully
    if (inFence) {
      flushCode(out, codeBuf, lang);
      out.push(`${GRAY}└─${R}`);
    }

    return out.join("\n");
  }

  // ── Tool badge ──────────────────────────────────────────────────────────────
  const TOOL_META = {
    recall:              { icon: "⟳", label: "recalling memory",       color: BLUE    },
    remember:            { icon: "✦", label: "saving memory",          color: GREEN   },
    backfill_embeddings: { icon: "⟳", label: "backfilling embeddings", color: GRAY    },
    deduplicate_memories:{ icon: "⟳", label: "deduplicating",          color: GRAY    },
    forget:              { icon: "✕", label: "forgetting memory",      color: RED     },
  };

  function toolBadge(name) {
    const meta  = TOOL_META[name] || { icon: "◆", label: name, color: MAGENTA };
    return `${meta.color}${meta.icon} ${meta.label}${GRAY}…${R}`;
  }

  // ── State ───────────────────────────────────────────────────────────────────
  let inReasoning   = false;
  let answerStarted = false;
  let answerBuffer  = "";   // accumulate full answer for markdown render
  let turnStartMs   = null; // for elapsed time in token footer

  return {
    send(msg) {
      switch (msg.type) {

        // ── stream_start: swallow silently — do NOT print the blank ↳ line ──
        case "stream_start":
          turnStartMs = Date.now();
          break;

        // ── tool use: one clear dim badge, then spinner while waiting ────────
        case "tool":
          stopSpinner();
          out(`\n  ${toolBadge(msg.name)}\n`);
          startSpinner("working");
          break;

        // ── reasoning block ──────────────────────────────────────────────────
        case "reasoning_start":
          if (showReasoning) {
            stopSpinner();
            out(`\n${GRAY}╭─ thinking ${"─".repeat(34)}╮${R}\n`);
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
            startSpinner("writing");
          }
          break;

        // ── answer tokens: buffer silently, render on stream_end ─────────────
        case "token":
          if (!answerStarted) {
            answerStarted = true;
            if (!inReasoning) startSpinner("writing");
          }
          answerBuffer += msg.text;
          break;

        case "retract":
          answerBuffer = "";
          answerStarted = false;
          break;

        // ── turn complete: NOW render the buffered answer ─────────────────────
        case "stream_end": {
          stopSpinner();
          const hadAnswer = answerStarted && Boolean(answerBuffer.trim());
          if (hadAnswer) {
            // In round-table mode agent_id identifies the speaker (α/β vs single A)
            const isRt = Boolean(msg.agent_id);
            const label = msg.agent_id === "verifier"
              ? `${MAGENTA}${BOLD}β:${R}`
              : isRt ? `${CYAN}${BOLD}α:${R}` : `${CYAN}${BOLD}Aperio${R}`;
            const rendered = renderMarkdown(answerBuffer.trimEnd());
            out(`\n${label}\n${rendered}\n`);
            if (showStats && msg.usage) {
              const { input_tokens: inn = 0, output_tokens: out = 0, thinking_tokens: think = 0 } = msg.usage;
              const elapsed = turnStartMs ? ((Date.now() - turnStartMs) / 1000).toFixed(1) : null;
              const parts = [
                inn   ? `${inn.toLocaleString()} in`      : null,
                out   ? `${out.toLocaleString()} out`     : null,
                think ? `${think.toLocaleString()} think` : null,
                elapsed ? `${elapsed}s` : null,
              ].filter(Boolean);
              if (parts.length) out(`${GRAY}  [${parts.join(" · ")}]${R}\n`);
            }
            out("\n");
            turnStartMs = null;
          } else {
            // Tool-decision phase: model thought but produced no text yet — keep
            // the spinner going so the user sees activity rather than silence.
            startSpinner("working");
          }
          answerStarted = false;
          answerBuffer  = "";
          inReasoning   = false;
          // In round-table mode each agent emits stream_end — only the final
          // roundtable_agreed / roundtable_no_agreement / roundtable_aborted
          // event calls onTurnDone(). For single-agent turns, call it here.
          if (!msg.agent_id) onTurnDone();
          break;
        }

        case "thinking":
          startSpinner("thinking");
          break;

        // ── llamacpp.md Phase 5: evidence-gated slow-turn hint ───────────────
        case "slow_local_turn_detected":
          out(
            `\n${YELLOW}🐢 ${msg.model} is generating slowly (~${msg.genTps} tok/s). ${msg.hint || "Try the fast-low-vram profile."}${R}\n`
          );
          break;

        case "error":
          stopSpinner();
          out(`\n${RED}✖ error: ${msg.text}${R}\n\n`);
          answerStarted = false;
          answerBuffer  = "";
          onTurnDone();
          break;

        // ── loop guard: repeated tool call broken ──────────────────────────
        case "tool_repeat_break":
          out(
            `\n${YELLOW}⟲ ${msg.model} repeated the same tool call ${msg.repeats}× in a row — answering without tools this turn${R}\n`
          );
          break;

        // ── loop guard: per-turn tool-step cap reached ─────────────────────
        case "tool_step_limit":
          out(
            `\n${YELLOW}⟲ ${msg.model} used ${msg.steps} tool-calling passes in one reply (limit ${msg.limit}) — answering without tools now${R}\n`
          );
          break;

        // ── P0: tool budget exhausted ────────────────────────────────────────
        case "tool_budget_exhausted":
          stopSpinner();
          out(
            `\n${RED}✖ tool budget exhausted${R} ${GRAY}(${msg.count} failures: ${(msg.kinds || []).join(", ")})${R}\n`
          );
          break;

        // ── P0: generated file ───────────────────────────────────────────────
        case "generated_file":
          stopSpinner();
          out(
            `\n${GREEN}↓ generated:${R} ${msg.filename}${msg.sizeKb ? ` ${GRAY}(${msg.sizeKb} KB)${R}` : ""}\n`
          );
          break;

        // ── P1 (#539): confirmations and durable interrupts ──────────────────
        // The predecessor of these three was a `delete_confirm_pending` case,
        // removed with them: nothing in lib/ or mcp/ has emitted that event
        // since the generic confirm flow replaced it, so the branch was dead
        // and the terminal's only confirmation path was unreachable code.
        case "action_confirm_pending":
          stopSpinner();
          if (onDecisionEvent) onDecisionEvent(msg);
          else out(renderConfirmPending(toConfirmEntry(msg)));
          break;

        case "interrupts":
          if (onDecisionEvent) onDecisionEvent(msg);
          else out(renderInterrupts(toInterruptEntries(msg.interrupts)));
          break;

        case "interrupt_decided":
          stopSpinner();
          if (onDecisionEvent) onDecisionEvent(msg);
          else out(renderInterruptDecided(msg));
          break;

        // ── P0: context trimmed ──────────────────────────────────────────────
        case "context_trimmed":
          setHeaderCtxPct(msg.pct);
          out(
            `\n${GRAY}✂ dropped ${msg.dropped} old message${msg.dropped !== 1 ? "s" : ""} (${msg.pct}% pressure)${R}\n`
          );
          break;

        // ── P1: context pressure warnings ───────────────────────────────────
        case "context_warning":
          setHeaderCtxPct(msg.pct);
          out(
            `\n${YELLOW}⚠ context: ${msg.pct}% used${R}\n`
          );
          break;

        case "context_handoff_suggested":
          out(
            `\n${YELLOW}⟳ context: ${msg.pct}% — consider "summarize" or "/handoff"${R}\n`
          );
          break;

        case "context_summarize_suggested":
          out(
            `\n${YELLOW}⚡ context: ${msg.pct}% — auto-summarizing…${R}\n`
          );
          break;

        // ── P1: per-tool start / result ──────────────────────────────────────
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

        // ── P1: skills matched ───────────────────────────────────────────────
        case "skills_matched": {
          const names = (msg.skills || []).map(s => s.name || s).join(", ");
          if (names) out(`\n${GRAY}  ⚡ skills: ${names}${R}\n`);
          break;
        }

        // ── P1: inline recall result ─────────────────────────────────────────
        case "recall_result":
          if (msg.text) out(`\n${BLUE}  ⟳ recalled:${R} ${DIM}${msg.text}${R}\n`);
          break;

        // ── P1: expiring memory chip ─────────────────────────────────────────
        case "ttl_chip":
          out(
            `\n${GRAY}  ⏱ memory "${msg.title}" expires ${msg.expires_at}${R}\n`
          );
          break;

        // ── informational: context summarized ────────────────────────────────
        case "context_summarized":
          stopSpinner();
          if (msg.ok) {
            out(`\n${GREEN}  ✓ summarized${msg.saved ? " and saved to memory" : ""}${R}\n\n`);
          } else {
            out(`\n${YELLOW}  ⚠ summarize: ${msg.reason}${R}\n\n`);
          }
          onTurnDone();
          break;

        // ── informational: handoff written ───────────────────────────────────
        case "handoff_written":
          stopSpinner();
          if (msg.ok) {
            out(`\n${GREEN}  ✓ handoff written:${R} ${msg.path}\n\n`);
          } else {
            out(`\n${YELLOW}  ⚠ handoff: ${msg.reason}${R}\n\n`);
          }
          onTurnDone();
          break;

        // ── informational: suggestions saved ────────────────────────────────
        case "suggestions_saved":
          out(
            `\n${GRAY}  ✦ ${msg.saved}/${msg.total} suggestion${msg.total !== 1 ? "s" : ""} saved${R}\n`
          );
          break;

        // ── workflow detection: multi-tool turn completed ──────────────────
        case "workflow_suggestion": {
          if (onWorkflowSuggestion) onWorkflowSuggestion(msg);
          const chain = (msg.steps?.length ? msg.steps.map(s => s.split(" ")[0]) : msg.names || []).join(" → ");
          out(
            `\n${GREEN}  ⚡ This looks like a workflow: ${chain}${R}\n` +
            `${GRAY}     Save it to repeat it later? Type: /save-workflow <name>${R}\n`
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
          out(`\n${GREEN}  ⚡ following your saved workflow "${msg.title}"${R}\n${numberedSteps(msg.steps)}`);
          break;

        case "workflow_saved":
          stopSpinner();
          out(`\n${GREEN}  ✓ saved workflow "${msg.title}"${R}\n${numberedSteps(msg.steps)}${GRAY}  Next time you ask for something similar, I will follow these steps.${R}\n\n`);
          onTurnDone();
          break;

        case "startup_breakdown": {
          const skillNames = (msg.skills || []).map(s => s.name).join(", ");
          const parts = [`identity: ~${msg.identity}t`];
          if (skillNames) parts.push(`skills: ${skillNames}`);
          out(`${GRAY}  [${parts.join(" · ")}]${R}\n`);
          break;
        }

        // ── informational: session events ────────────────────────────────────
        case "session_created":
        case "session_resumed":
        case "paths_updated":
          break; // silently acknowledge

        // ── round-table events ───────────────────────────────────────────────
        case "roundtable_phase": {
          const PHASE_LABEL = { answer: "Answer", review: "Review", revise: "Revise" };
          const label = PHASE_LABEL[msg.phase] ?? msg.phase;
          const agent = msg.agent_id === "verifier" ? `${MAGENTA}β${R}` : `${CYAN}α${R}`;
          out(`\n${GRAY}[${"─".repeat(4)} ${label} — ${agent} ${"─".repeat(4)}]${R}\n`);
          break;
        }

        case "roundtable_agreed":
          stopSpinner();
          out(`\n${GREEN}${BOLD}✓ Consensus reached${R} ${GRAY}(${msg.rounds} turn${msg.rounds !== 1 ? "s" : ""})${R}\n`);
          onTurnDone();
          break;

        case "roundtable_no_agreement": {
          stopSpinner();
          out(`\n${YELLOW}${BOLD}⚠ No consensus${R} ${GRAY}(${msg.rounds} turn${msg.rounds !== 1 ? "s" : ""})${R}\n`);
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
            `\n${RED}✖ agent ${msg.agent_id} failed (${msg.phase}): ${msg.message}${R}\n`
          );
          onTurnDone();
          break;

        case "roundtable_aborted":
          stopSpinner();
          out(`\n${GRAY}↩ round-table aborted after ${msg.rounds} turn${msg.rounds !== 1 ? "s" : ""}${R}\n\n`);
          onTurnDone();
          break;

        // silently swallow browser-only events
        case "status":
        case "provider":
        case "memories":
        case "deleted":
          break;

        // ── fallback: unknown events ─────────────────────────────────────────
        default:
          out(`${GRAY}  [event: ${msg.type}]${R}\n`);
          break;
      }
    },
  };
}