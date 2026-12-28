import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import { configDefault } from "../../lib/config.js";
import { runtimeRoot } from "../../lib/helpers/runtimeRoot.js";

export const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function sqlitePath() {
  const value = process.env.SQLITE_PATH || configDefault("SQLITE_PATH");
  return value === ":memory:" ? value : resolve(runtimeRoot(APP_ROOT), value);
}
