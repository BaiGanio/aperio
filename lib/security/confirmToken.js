import { randomBytes } from "node:crypto";

export const TOKEN_PREFIXES = Object.freeze(["iss", "del", "wr", "db", "idx", "tpl", "set"]);

const SHAPE = `(?:${TOKEN_PREFIXES.join("|")})_[a-z0-9]+`;
const TOKEN_LINE = new RegExp(`\\bToken:\\s*(${SHAPE})\\b`, "i");
const WHOLE_TOKEN = new RegExp(`^${SHAPE}$`);

export const isConfirmToken = (text) => typeof text === "string" && WHOLE_TOKEN.test(text);

export const confirmTokenIn = (text) => (typeof text === "string" ? TOKEN_LINE.exec(text)?.[1] ?? null : null);

export function changeIn(text) {
  const line = typeof text === "string" ? /^Change: (\{.*\})$/m.exec(text)?.[1] : null;
  if (!line) return null;
  try { return JSON.parse(line); } catch { return null; }
}

export function confirmToken(prefix, bytes = 6) {
  return `${prefix}_${randomBytes(bytes).toString("hex")}`;
}
