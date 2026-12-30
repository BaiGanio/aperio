import { realpathSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { householdRoot } from "../paths.mjs";
import { resolveLlamaCppCommand } from "../../../lib/helpers/llamacppBinary.js";
import { resolveModelCacheDir } from "../../../lib/helpers/modelCache.js";

export const LIVE_TESTS = {
  bills: "tests/docint/harness/document-intelligence-skill-harness.mjs",
  simple: "tests/docint/harness/gemma-simple-capability-harness.mjs",
};

function realPathOrNull(file, realpath) {
  try { return realpath(file); } catch { return null; }
}

function findProgram(command, { env, realpath }) {
  const candidates = isAbsolute(command)
    ? [command]
    : String(env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, command));
  for (const candidate of candidates) {
    const real = realPathOrNull(candidate, realpath);
    if (real) return real;
  }
  return null;
}

export function liveBox({ env = process.env, realpath = realpathSync, command = resolveLlamaCppCommand({ env }) } = {}) {
  const household = realpath(householdRoot(env));
  const modelCache = realPathOrNull(resolveModelCacheDir(env), realpath);
  const engine = findProgram(command, { env, realpath });
  return {
    readable: [household, ...(modelCache ? [modelCache] : [])],
    programs: engine ? [engine] : [],
    env: {
      HOUSEHOLD_ROOT: household,
      DOCINT_EVALUATION_PROVIDER: "llamacpp",
      LLAMACPP_CHECK_UPDATES: "off",
      ...(modelCache ? { LLAMA_CACHE: modelCache } : {}),
      ...(engine ? { LLAMACPP_VENDOR_DIR: dirname(engine) } : {}),
    },
  };
}
