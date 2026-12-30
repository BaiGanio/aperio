import { realpathSync } from "node:fs";
import os from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { resolveLlamaCppCommand } from "../lib/helpers/llamacppBinary.js";
import { resolveModelCacheDir } from "../lib/helpers/modelCache.js";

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

export function engineBox({
  env = process.env, home = os.homedir(), realpath = realpathSync, command = resolveLlamaCppCommand({ env }),
} = {}) {
  const models = realPathOrNull(resolveModelCacheDir(env), realpath);
  const embeddings = realPathOrNull((env.TRANSFORMERS_CACHE || "~/.cache/aperio/transformers").replace(/^~(?=\/|$)/, home), realpath);
  const engine = findProgram(command, { env, realpath });
  return {
    readable: [models, embeddings].filter(Boolean),
    programs: engine ? [engine] : [],
    env: {
      NODE_ENV: undefined,
      LLAMACPP_CHECK_UPDATES: "off",
      ...(models ? { LLAMA_CACHE: models } : {}),
      ...(embeddings ? { TRANSFORMERS_CACHE: embeddings } : {}),
      ...(engine ? { LLAMACPP_VENDOR_DIR: dirname(engine) } : {}),
    },
  };
}
