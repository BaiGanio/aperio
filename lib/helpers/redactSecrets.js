// lib/helpers/redactSecrets.js
// PRIVACY-01 — scrub high-confidence credentials out of text before it leaves
// the machine for a *cloud* provider (Anthropic/DeepSeek/Gemini/claude-code).
// Conservative by design: only patterns that are almost never legitimate chat
// content, so normal prose/code is untouched. Each hit becomes [REDACTED:<kind>].
//
// This is a backstop, not a guarantee — it can't catch every secret shape. It
// exists so an API key that lands in a memory, file, or tool output doesn't get
// shipped to a third-party model by accident.

const RULES = [
  {
    kind: "uri-password",
    re: /\b((?:postgres|postgresql|mysql|mongodb|mongodb\+srv|redis|amqp|amqps):\/\/[^:/\s]+:)([^@\s]+)@/gi,
    replace: (_m, prefix) => `${prefix}[REDACTED:uri-password]@`,
  },
  {
    kind: "private-key",
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
    replace: () => "[REDACTED:private-key]",
  },
  {
    kind: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: () => "[REDACTED:jwt]",
  },
  { kind: "aws-key", re: /\bAKIA[0-9A-Z]{16}\b/g, replace: () => "[REDACTED:aws-key]" },
  { kind: "api-key", re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/g, replace: () => "[REDACTED:api-key]" },
  { kind: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b/g, replace: () => "[REDACTED:github-token]" },
  { kind: "google-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g, replace: () => "[REDACTED:google-key]" },
  { kind: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: () => "[REDACTED:slack-token]" },
  {
    kind: "assigned-secret",
    re: /\b(api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token|client[_-]?secret)(["']?\s*[:=]\s*["']?)([^\s"']{6,})/gi,
    replace: (_m, key, sep, _val) => `${key}${sep}[REDACTED:assigned-secret]`,
  },
];

const SAVE_ONLY = [
  /-----BEGIN [A-Z0-9 ]+-----/,
  /\b(?:token|pwd)\s*[:=]\s*\S+/i,
  /\b[0-9a-f]{32,}\b/i,
];
const BASE64_RUN = /[A-Za-z0-9+/]{32,}={0,2}/g;
const isMixedRun = (run) => /\d/.test(run) && /[A-Za-z]/.test(run);

export function hasSecret(text) {
  if (typeof text !== "string" || !text) return false;
  if (RULES.some(({ re }) => text.search(re) !== -1)) return true;
  if (SAVE_ONLY.some((re) => re.test(text))) return true;
  return [...text.matchAll(BASE64_RUN)].some(([run]) => isMixedRun(run));
}

// Redact a single string. Non-strings pass through unchanged.
export function redactSecrets(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  for (const { re, replace } of RULES) out = out.replace(re, replace);
  return out;
}

const MAX_DEPTH = 20;

export function redactDeep(value, depth = 0, seen = new Map()) {
  if (typeof value === "string") return redactSecrets(value);
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);
  if (depth >= MAX_DEPTH) return "[too deep]";
  if (typeof value.toJSON === "function") return redactDeep(value.toJSON(), depth + 1, seen);
  const copy = Array.isArray(value) ? [] : {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) copy[key] = redactDeep(item, depth + 1, seen);
  return copy;
}

// Redact one content block. A tool_result's payload lives at block.content
// (string, or a nested array of blocks — e.g. the image bridge's
// [{type:"text",...}, {type:"image",...}] shape) rather than block.text, so
// both must be scrubbed, recursively.
function redactBlock(block) {
  if (!block || typeof block !== "object") return block;
  let out = block;
  if (typeof block.text === "string") out = { ...out, text: redactSecrets(block.text) };
  if (typeof block.content === "string") out = { ...out, content: redactSecrets(block.content) };
  else if (Array.isArray(block.content)) out = { ...out, content: block.content.map(redactBlock) };
  return out;
}

// Redact the text inside a provider message array without altering structure
// (tool_use / tool_result blocks keep their shape; only human-readable text and
// string content are scrubbed). Returns a new array; inputs are not mutated.
export function redactMessages(messages) {
  if (!Array.isArray(messages)) return messages;
  return messages.map((m) => {
    if (!m || typeof m !== "object") return m;
    if (typeof m.content === "string") return { ...m, content: redactSecrets(m.content) };
    if (Array.isArray(m.content)) return { ...m, content: m.content.map(redactBlock) };
    return m;
  });
}
