import { randomBytes } from "node:crypto";

const CONFIRM_TOKEN = /\bToken:\s*((?:iss|del|wr|db|idx|tpl)_[a-z0-9]+)\b/i;

export const confirmTokenIn = (text) => (typeof text === "string" ? CONFIRM_TOKEN.exec(text)?.[1] ?? null : null);

export function confirmToken(prefix, bytes = 6) {
  return `${prefix}_${randomBytes(bytes).toString("hex")}`;
}
