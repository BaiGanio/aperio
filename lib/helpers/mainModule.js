import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function isStartFile(file, entry = process.argv[1]) {
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(file);
  } catch {
    return false;
  }
}

export function isMainModule(moduleUrl, ...entry) {
  return isStartFile(fileURLToPath(moduleUrl), ...entry);
}
