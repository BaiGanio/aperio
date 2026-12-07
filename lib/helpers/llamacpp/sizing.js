import { resolveModelFacts } from "../../providers/index.js";
import { CONFIG } from "../../config.js";

const DEFAULT_SERVE_CTX = Number(CONFIG.find(entry => entry.key === "LLAMACPP_SERVE_CTX").default);

const PROFILE_CTX_CAP = {
  "fast-low-vram": 16384,
  "long-context": 262144,
};

export function pickContext({ cap, headerContext }) {
  return headerContext > 0 ? Math.min(cap, headerContext) : cap;
}

export function serveCtxFor(modelKey, env, hardware, profile, extraOpts = {}) {
  const configured = parseInt(env.LLAMACPP_SERVE_CTX, 10);
  const cap = configured > 0 ? configured : PROFILE_CTX_CAP[profile] ?? DEFAULT_SERVE_CTX;
  const ctx = pickContext({ cap, headerContext: modelFactsFor(modelKey, hardware, env).maxContext });
  return extraOpts.ceiling ? Math.min(ctx, extraOpts.ceiling) : ctx;
}

export function modelFactsFor(modelKey, hardware, env = process.env) {
  return hardware.modelCacheDir
    ? resolveModelFacts(modelKey, { ...env, LLAMA_CACHE: hardware.modelCacheDir })
    : resolveModelFacts(modelKey, env);
}
