import { randomBytes } from "node:crypto";

export function confirmToken(prefix, bytes = 6) {
  return `${prefix}_${randomBytes(bytes).toString("hex")}`;
}
