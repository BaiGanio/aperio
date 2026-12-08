import { isWritePathAllowed, gatedRead } from "../../../lib/routes/paths.js";

export async function save(p) {
  if (!isWritePathAllowed(p)) return "denied";
  const ok = await isWritePathAllowed(p);
  const both = await Promise.all([gatedRead(p), gatedRead(p)]);
  return { ok, both };
}

export function check(p) {
  return isWritePathAllowed(p);
}
