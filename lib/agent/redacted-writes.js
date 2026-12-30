import { hasPlaceholder, maskOriginals, PLACEHOLDER_REFUSED, restore } from "../privacy/redact.js";
import { MUTATION_FILE_TOOLS } from "./tool-profiles.js";

const MEMORY_WRITES = new Set(["remember", "propose_memory", "update_memory"]);
const SHARED_WRITES = new Set(["wiki_write", "propose_wiki", "db_execute"]);
const SENSITIVE_TIER = 2;

function restoreDeep(value, map) {
  if (typeof value === "string") return restore(value, map);
  if (Array.isArray(value)) return value.map(item => restoreDeep(item, map));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "path" ? item : restoreDeep(item, map)]));
  }
  return value;
}

export function prepareLocalWrite(name, args, redactionMap) {
  const isMemoryWrite = MEMORY_WRITES.has(name);
  const restorable = isMemoryWrite || MUTATION_FILE_TOOLS.has(name);
  if (!restorable && !SHARED_WRITES.has(name)) return { args };
  if (!hasPlaceholder(args)) return { args };
  const restored = restorable ? restoreDeep(args, redactionMap) : args;
  if (hasPlaceholder(restored)) return { args, refusal: PLACEHOLDER_REFUSED };
  return { args: isMemoryWrite ? { ...restored, tier: Math.max(restored.tier ?? 1, SENSITIVE_TIER) } : restored };
}

export function maskToolResult(result, redactionMap) {
  if (Array.isArray(result)) {
    return result.map(block => typeof block?.text === "string" ? { ...block, text: maskOriginals(block.text, redactionMap) } : block);
  }
  return maskOriginals(result, redactionMap);
}
