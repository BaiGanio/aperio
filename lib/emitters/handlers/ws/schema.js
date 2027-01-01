import { wsMaxPayloadBytes } from "../../../helpers/attachmentLimits.js";

const TURN_ID = 128;
const ID = 128;
const PATH_MAX = 4096;
const POISON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_DEPTH = 32;

const req = (kind, max, extra = {}) => ({ kind, required: true, ...(max ? { max } : {}), ...extra });
const opt = (kind, max, extra = {}) => ({ kind, ...(max ? { max } : {}), ...extra });

const freezeAll = (table) => Object.freeze(Object.fromEntries(Object.entries(table).map(
  ([type, fields]) => [type, Object.freeze(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, Object.freeze(v)])))])));

export const CLIENT_TYPES = freezeAll({
  init: { lang: opt("string", 8), terminal: opt("bool") },
  set_lang: { lang: req("string", 8) },
  set_paths: { paths: req("array", 0, { of: "string", itemMax: PATH_MAX, itemNonEmpty: true }) },
  chat: {
    text: req("string"),
    turnId: opt("string", TURN_ID),
    attachments: opt("array", 64, { of: "object" }),
    roundtable: opt("bool"),
    interrupted: opt("bool"),
    forcedSkills: opt("array", 64, { of: "string", itemMax: 128 }),
  },
  stop: { turnId: opt("string", TURN_ID) },
  get_memories: {},
  get_self_memories: {},
  delete_memory: { id: req("string", ID) },
  summarize: {},
  save_summary: { accepted: req("bool") },
  discuss_start: {},
  discuss_confirm: { accepted: req("bool") },
  handoff: { focus: opt("string", 2000) },
  branch_conversation: {},
  save_suggestions: { items: req("array", 100, { of: "object" }) },
  save_workflow: {
    title: req("string", 80),
    request: opt("string", 4000),
    steps: req("array", 50, { of: "string", itemMax: 500, itemNonEmpty: true }),
  },
  confirm_action: { token: req("string", 64), tool: req("string", 64), choice: opt("string", 8) },
  sandbox_net_answer: { id: req("string", 64), choice: req("string", 8) },
  interrupt_decision: {
    id: opt("string", ID),
    token: opt("string", ID),
    decision: req("string", 16),
    editedArguments: opt("object"),
    response: opt("string", 16384),
  },
  restore_session: { id: req("string", ID) },
  resume_session: { id: req("string", ID) },
  switch_model: { provider: req("string", 64), model: req("string", 256), history: opt("string", 8) },
});

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const KIND_OK = {
  string: (v) => typeof v === "string",
  bool: (v) => typeof v === "boolean",
  object: isPlainObject,
  array: Array.isArray,
};
const article = (kind) => (kind === "object" || kind === "array" ? "an" : "a");

function hasPoisonKey(value, depth = 0) {
  if (depth > MAX_DEPTH || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => hasPoisonKey(item, depth + 1));
  return Object.keys(value).some((key) => POISON_KEYS.has(key) || hasPoisonKey(value[key], depth + 1));
}

function checkItems(type, name, spec, items) {
  const where = `${type}.${name}`;
  for (const item of items) {
    if (!KIND_OK[spec.of](item)) return `${where}: every item must be ${article(spec.of)} ${spec.of}`;
    if (spec.itemMax && item.length > spec.itemMax) return `${where}: an item is longer than ${spec.itemMax}`;
    if (spec.itemNonEmpty && !item.trim()) return `${where}: an item is empty`;
  }
  return null;
}

function checkField(type, name, spec, value) {
  const where = `${type}.${name}`;
  if (!KIND_OK[spec.kind](value)) return `${where}: must be ${article(spec.kind)} ${spec.kind}`;
  if (spec.max && value.length > spec.max) {
    return `${where}: longer than ${spec.max}${spec.kind === "array" ? " items" : ""}`;
  }
  if (spec.of) return checkItems(type, name, spec, value);
  return null;
}

function byteLength(s, max) {
  if (s.length > max || s.length * 3 <= max) return s.length;
  return Buffer.byteLength(s, "utf8");
}

function frameText(raw, maxBytes) {
  const tooLarge = { error: { code: "too_large", message: `frame is larger than ${maxBytes} bytes` } };
  if (typeof raw === "string") return byteLength(raw, maxBytes) > maxBytes ? tooLarge : { text: raw };
  const bytes = Array.isArray(raw) && raw.every((part) => part instanceof Uint8Array) ? Buffer.concat(raw)
    : raw instanceof Uint8Array || raw instanceof ArrayBuffer ? Buffer.from(raw) : null;
  if (!bytes) return { error: { code: "bad_json", message: "frame is not text" } };
  if (bytes.byteLength > maxBytes) return tooLarge;
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { error: { code: "bad_json", message: "frame is not valid UTF-8" } };
  }
}

export function parseClientFrame(raw, { maxBytes = wsMaxPayloadBytes() } = {}) {
  const reject = (code, message, type) => ({ ok: false, error: { code, message, ...(type ? { type } : {}) } });
  const read = frameText(raw, maxBytes);
  if (read.error) return { ok: false, error: read.error };

  let data;
  try {
    data = JSON.parse(read.text);
  } catch {
    return reject("bad_json", "frame is not valid JSON");
  }
  if (!isPlainObject(data)) return reject("not_object", "frame must be a JSON object");
  const { type } = data;
  if (typeof type !== "string" || !Object.hasOwn(CLIENT_TYPES, type)) return reject("unknown_type", "unknown message type");
  if (hasPoisonKey(data)) return reject("bad_field", `${type}: a reserved key (__proto__, constructor, prototype) is not allowed`, type);

  const msg = { type };
  for (const [name, spec] of Object.entries(CLIENT_TYPES[type])) {
    const value = data[name];
    if (value === undefined || (value === null && !spec.required)) {
      if (spec.required) return reject("missing_field", `${type}.${name}: is required`, type);
      continue;
    }
    const why = checkField(type, name, spec, value);
    if (why) return reject("bad_field", why, type);
    msg[name] = value;
  }
  return { ok: true, msg };
}
