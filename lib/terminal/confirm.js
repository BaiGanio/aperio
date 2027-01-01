// lib/terminal/confirm.js
// Transport-neutral confirmation / interrupt interaction layer (#539, P1).
//
// A consequential tool call does not execute on the model's word. tool-hooks.js
// emits `action_confirm_pending` with a one-shot token, and the interrupt
// service additionally persists the request so it survives a reload — the
// server replays those as `interrupts` on connect. The browser renders both and
// answers with `confirm_action` / `interrupt_decision`.
//
// The terminal had neither. `cliEmitter` printed `[event: action_confirm_pending]`
// without even the token, so a write/delete/database/index/template action could
// not be finished at all: not approved, not rejected, not visible. This module
// is the missing half, and it is deliberately free of any transport:
//
//   • a store of what is awaiting a decision, numbered for reference
//   • renderers that turn each event into terminal text
//   • a parser for the user's answer
//
// proxy.js answers over the WebSocket; standalone.js answers by calling the tool
// with its confirmation token in-process. Neither one duplicates tool-specific
// confirmation logic — that stays in lib/routes/api-interrupts.js, behind the
// same handlers the browser uses.

import { R, BOLD, DIM, GRAY, GREEN, RED, YELLOW, CYAN } from "../utils/chat-utils.js";
import { PROPOSE_TOOL } from "../helpers/confirmableTools.js";
import { isConfirmToken } from "../security/confirmToken.js";
import { EN, fill } from "./strings.js";

/** The decisions the server's interrupt service accepts. */
export const DECISIONS = ["approve", "reject", "respond", "edit"];

/** An ephemeral confirm token only ever runs or is dropped. */
const CONFIRM_DECISIONS = ["approve", "reject"];

const UUID_RE  = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Is this word a reference to a pending item rather than the start of free
 * text? A bare index, a confirm token, or a durable interrupt's UUID. Anything
 * else — including an English word — is treated as the message body, so
 * `/respond use the other path` does not lose its first word.
 *
 * @param {string} word
 * @returns {boolean}
 */
export function looksLikeRef(word) {
  if (!word) return false;
  return /^\d+$/.test(word) || isConfirmToken(word) || UUID_RE.test(word);
}

/**
 * Shape an `action_confirm_pending` event into a pending entry.
 * @param {object} msg
 * @returns {object}
 */
export function toConfirmEntry(msg) {
  return {
    kind: "confirm",
    token: msg.token,
    tool: msg.tool,
    label: msg.label || "Confirm action",
    summary: msg.summary || "",
    destructive: Boolean(msg.destructive),
    allowed: CONFIRM_DECISIONS,
  };
}

/**
 * Shape an `interrupts` event's rows into pending entries. A row that arrives
 * without `allowedDecisions` falls back to approve/reject rather than offering
 * every decision: over-offering would hand the user a command the service then
 * refuses.
 *
 * @param {object[]} rows
 * @returns {object[]}
 */
export function toInterruptEntries(rows) {
  return (Array.isArray(rows) ? rows : []).map(row => ({
    kind: "interrupt",
    id: row.id,
    tool: row.tool,
    summary: summarizeArguments(row.arguments),
    args: row.arguments ?? null,
    destructive: row.tool === "delete_file" || row.tool === "db_execute",
    allowed: (Array.isArray(row.allowedDecisions) && row.allowedDecisions.length)
      ? row.allowedDecisions.filter(d => DECISIONS.includes(d))
      : CONFIRM_DECISIONS,
  }));
}

/**
 * Holds what is awaiting the user's decision, in one numbered list across both
 * kinds. `action_confirm_pending` is a single live proposal (the agent stops its
 * turn on it), while `interrupts` is the server's full replay of durable pending
 * rows and therefore replaces the previous list wholesale.
 */
export function createPendingDecisions() {
  /** @type {object|null} */
  let confirm = null;
  /** @type {object[]} */
  let interrupts = [];

  return {
    /** @param {object} msg an `action_confirm_pending` event */
    setConfirm(msg) { confirm = toConfirmEntry(msg); },

    /** @param {object[]} rows serialized interrupts from an `interrupts` event */
    setInterrupts(rows) { interrupts = toInterruptEntries(rows); },

    /** Everything awaiting a decision; the live confirm proposal leads. */
    list() {
      return confirm ? [confirm, ...interrupts] : [...interrupts];
    },

    /** Forget one entry once it has been decided. */
    remove(entry) {
      if (!entry) return;
      if (entry.kind === "confirm") { confirm = null; return; }
      interrupts = interrupts.filter(i => i.id !== entry.id);
    },

    clear() { confirm = null; interrupts = []; },

    /**
     * Find the entry a decision command refers to.
     *
     * With no reference and exactly one pending entry, that entry is meant —
     * the common case, where `/approve` on its own must just work. With no
     * reference and several pending, the command is ambiguous and is refused
     * rather than guessed at: approving the wrong write is not recoverable.
     *
     * @param {string|undefined} ref index (1-based), token, or interrupt id
     * @returns {{ entry: object|null, error: string|null }}
     */
    resolve(ref, S = EN) {
      const entries = confirm ? [confirm, ...interrupts] : [...interrupts];
      if (entries.length === 0) return { entry: null, error: S.confirm_none };

      if (ref === undefined || ref === "") {
        if (entries.length === 1) return { entry: entries[0], error: null };
        return { entry: null, error: fill(S.confirm_which, { n: entries.length }) };
      }

      // An index when it names one, and otherwise not an index at all: an
      // interrupt id is a UUID, so a prefix of one can be all digits
      // ("11111111-…"). Reading that as item 11,111,111 and refusing would make
      // a legitimate id unusable, so an out-of-range number falls through to
      // prefix matching rather than erroring there.
      if (/^\d+$/.test(ref)) {
        const entry = entries[Number(ref) - 1];
        if (entry) return { entry, error: null };
      }

      const lower = ref.toLowerCase();
      const matches = entries.filter(e => (e.kind === "confirm" ? e.token : e.id).toLowerCase().startsWith(lower));
      if (matches.length === 1) return { entry: matches[0], error: null };
      if (matches.length === 0) return { entry: null, error: fill(S.confirm_no_match, { ref }) };
      return { entry: null, error: fill(S.confirm_many_match, { ref, n: matches.length }) };
    },
  };
}

/**
 * One line describing what a durable interrupt would do. The arguments bag is
 * tool-shaped, so the fields worth showing differ; path/query/folder cover
 * every tool in CONFIRMABLE_TOOLS and anything else degrades to the key list
 * rather than dumping a wall of JSON into the prompt.
 *
 * @param {object|null} args
 * @returns {string}
 */
export function summarizeArguments(args) {
  if (!args || typeof args !== "object") return "";
  if (args.setting) return `${args.label ?? args.setting}: ${args.from ?? "?"} → ${args.to ?? args.value}`;
  const first = args.path ?? args.sql ?? args.query ?? args.folder ?? args.title ?? args.name;
  if (typeof first === "string") return first.length > 160 ? `${first.slice(0, 157)}…` : first;
  const keys = Object.keys(args);
  return keys.length ? `{ ${keys.join(", ")} }` : "";
}

/** The `approve / reject / …` hint line for one entry. */
function choicesLine(allowed, ref) {
  const suffix = ref == null ? "" : ` ${ref}`;
  return allowed.map(d => {
    if (d === "respond") return `${BOLD}/respond${R}${suffix} <text>`;
    if (d === "edit")    return `${BOLD}/edit${R}${suffix} <json>`;
    return `${BOLD}/${d}${R}${suffix}`;
  }).join(`${GRAY}  ·  ${R}`);
}

export function renderConfirmPending(entry, S = EN) {
  const mark = entry.destructive ? `${RED}⚠${R}` : `${YELLOW}⚠${R}`;
  const lines = [
    "",
    `${mark} ${BOLD}${S.confirm_required}${R}${entry.destructive ? ` ${RED}(${S.confirm_destructive})${R}` : ""}`,
    `  ${GRAY}${S.confirm_action}:${R} ${entry.label}`,
    `  ${GRAY}${S.confirm_tool}:${R} ${entry.tool}`,
  ];
  if (entry.summary) {
    for (const line of entry.summary.split("\n")) lines.push(`  ${GRAY}│${R} ${DIM}${line}${R}`);
  }
  lines.push(`  ${GRAY}${S.confirm_token}:${R} ${DIM}${entry.token}${R}`);
  lines.push(`  ${choicesLine(entry.allowed, null)}`);
  lines.push("");
  return lines.join("\n");
}

export function renderInterrupts(entries, offset = 0, S = EN) {
  if (!entries.length) return "";
  const lines = [
    "",
    `${YELLOW}⚠ ${fill(S.confirm_waiting, { n: entries.length })}${R}`,
  ];
  entries.forEach((entry, i) => {
    const n = offset + i + 1;
    lines.push(`  ${CYAN}${n}.${R} ${BOLD}${entry.tool}${R}${entry.summary ? `  ${DIM}${entry.summary}${R}` : ""}`);
    lines.push(`     ${choicesLine(entry.allowed, n)}`);
  });
  lines.push("");
  return lines.join("\n");
}

export function renderInterruptDecided(msg, S = EN) {
  const tool = msg.interrupt?.tool ?? S.confirm_action;
  if (msg.decision === "reject")  return `\n${GRAY}✕ ${fill(S.confirm_rejected, { tool })}${R}\n`;
  if (msg.decision === "respond") return `\n${GRAY}✎ ${fill(S.confirm_responded, { tool })}${R}\n`;
  return `\n${GREEN}✓ ${msg.decision === "edit" ? S.confirm_approved_edits : S.confirm_approved}${R} ${GRAY}— ${tool}${R}\n`;
}

export function renderPendingList(entries, S = EN) {
  if (!entries.length) return `\n${GRAY}  ${S.confirm_none}${R}\n\n`;
  const lines = [""];
  entries.forEach((entry, i) => {
    const ref = entry.kind === "confirm" ? entry.token : entry.id;
    lines.push(`  ${CYAN}${i + 1}.${R} ${BOLD}${entry.tool}${R} ${GRAY}${ref}${R}`);
    if (entry.summary) lines.push(`     ${DIM}${entry.summary.split("\n")[0]}${R}`);
    lines.push(`     ${choicesLine(entry.allowed, i + 1)}`);
  });
  lines.push("");
  return lines.join("\n");
}

export function planDecision(pending, cmd, S = EN) {
  const parsed = parseDecisionCommand(cmd);
  if (!parsed) return { action: "error", message: `Not a decision command: ${cmd}` };
  const { decision, ref, payload } = parsed;
  if (decision === "pending") return { action: "list" };

  const { entry, error } = pending.resolve(ref, S);
  if (error) return { action: "error", message: error };

  if (!entry.allowed.includes(decision)) {
    const offer = entry.allowed.map(d => `/${d}`).join(", ");
    return { action: "error", message: fill(S.confirm_not_accepted, { tool: entry.tool, decision: `/${decision}`, offer }) };
  }

  if (decision === "respond" && !payload) {
    return { action: "error", message: fill(S.confirm_need_text, { example: "/respond use the other path" }) };
  }

  let editedArguments;
  if (decision === "edit") {
    if (!payload) {
      return { action: "error", message: fill(S.confirm_need_json, { example: '/edit {"path":"notes.md"}' }) };
    }
    try {
      editedArguments = JSON.parse(payload);
    } catch (err) {
      return { action: "error", message: fill(S.confirm_bad_json, { error: err.message }) };
    }
    if (editedArguments === null || typeof editedArguments !== "object" || Array.isArray(editedArguments)) {
      return { action: "error", message: S.confirm_not_object };
    }
  }

  return { action: "decide", entry, decision, payload, editedArguments };
}

/**
 * The WebSocket message that carries a decision to the server, or null when the
 * decision needs no message at all.
 *
 * Rejecting a live `action_confirm_pending` proposal is that null case. The
 * token is one-shot and nothing executes until it is redeemed, so dropping it
 * IS the rejection — there is no `reject_action` message to send, and inventing
 * one would be a protocol addition the server does not accept. A durable row
 * behind that token stays pending and comes back in the next `interrupts`
 * replay, where /reject goes through interrupt_decision properly.
 *
 * Returning the shape from here rather than building it inline keeps the wire
 * contract testable without a socket, and is checked against the types
 * wsHandler.js actually accepts in protocol-parity.test.js.
 *
 * @param {object} plan a `planDecision` result with action "decide"
 * @returns {object|null}
 */
export function buildDecisionMessage(plan) {
  const { entry, decision, payload, editedArguments } = plan;
  if (entry.kind === "confirm") {
    if (decision === "reject") {
      return entry.tool === PROPOSE_TOOL ? { type: "interrupt_decision", id: entry.token, decision } : null;
    }
    return { type: "confirm_action", token: entry.token, tool: entry.tool };
  }
  return {
    type: "interrupt_decision",
    id: entry.id,
    decision,
    editedArguments,
    response: decision === "respond" ? payload : undefined,
  };
}

/** Is this a decision command? Used to route before the generic unknown-command path. */
export function isDecisionCommand(cmd) {
  return /^(approve|reject|respond|edit|pending)\b/i.test((cmd || "").trim());
}

/**
 * Parse a decision command into its parts. Returns null when `cmd` is not one,
 * so a caller can fall through to the other command predicates.
 *
 * `/respond 2 use the other path` splits as ref `2` + text; `/respond use the
 * other path` has no ref and keeps every word of the text (see looksLikeRef).
 *
 * @param {string} cmd the command with its leading "/" already stripped
 * @returns {{ decision: string, ref: string|undefined, payload: string }|null}
 */
export function parseDecisionCommand(cmd) {
  const trimmed = (cmd || "").trim();
  const m = trimmed.match(/^(approve|reject|respond|edit|pending)\b\s*([\s\S]*)$/i);
  if (!m) return null;
  const decision = m[1].toLowerCase();
  let rest = m[2].trim();
  let ref;
  const firstSpace = rest.search(/\s/);
  const firstWord = firstSpace === -1 ? rest : rest.slice(0, firstSpace);
  // `respond` and `edit` need a payload, so their single argument is the
  // payload, not a reference: `/edit 42` is a (bad) JSON body and must be
  // reported as such, while `/edit 1 {…}` names item 1. `/approve 1` has
  // nothing to follow the reference, so there the bare word is allowed to be
  // one.
  const refNeedsFollowingText = decision === "respond" || decision === "edit";
  if (looksLikeRef(firstWord) && !(refNeedsFollowingText && firstSpace === -1)) {
    ref = firstWord;
    rest = firstSpace === -1 ? "" : rest.slice(firstSpace).trim();
  }
  return { decision, ref, payload: rest };
}
