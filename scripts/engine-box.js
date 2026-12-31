import { realpathSync } from "node:fs";
import os from "node:os";
import { dirname } from "node:path";
import { findProgram, realPathOrNull, resolveLlamaCppCommand } from "../lib/helpers/llamacppBinary.js";
import { resolveModelCacheDir } from "../lib/helpers/modelCache.js";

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
