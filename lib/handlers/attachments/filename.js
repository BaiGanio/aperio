import path from "path";

export function sanitizeFilename(raw) {
  let safe = path.basename(raw || "unnamed");
  safe = safe.replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e]/g, "");
  if (safe.length > 200) safe = safe.slice(0, 197) + "...";
  return safe || "unnamed";
}
