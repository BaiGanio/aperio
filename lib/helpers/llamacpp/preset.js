// lib/helpers/llamacpp/preset.js — models.ini preset text builder + default model selection.

import { factsForHf, resolvePerfProfile, resolveKvCachePolicy, defaultLocalModel, DEFAULT_LOCAL_MODEL } from "../../providers/index.js";
import { modelCapabilities } from "../../providers/model-capabilities.js";
import { hasCachedMmproj } from "../ggufModelFacts.js";
import { resolveModelCacheDir } from "../modelCache.js";
import { LLAMACPP_MAIN_ALIAS, LLAMACPP_VLM_ALIAS } from "../llamacppAliases.js";
import { serveCtxFor } from "./sizing.js";
import { writeLateToolsTemplate } from "./lateToolsTemplate.js";
import { mtpPresetLines } from "./mtp.js";
import { PRESET_DIR, LLAMACPP_SLOTS } from "./constants.js";
import logger from "../logger.js";
import { mainPlusVlmFit, VLM_BRIDGE_CTX_CEILING } from "./vlm.js";
import { usesLocalVision } from "../visionRoute.js";
// GENERIC_MODEL_FACTS (conservative facts for a model absent from model_facts) now
// lives in lib/providers/index.js, shared with machineCapacityPct so the sizer
// and the navbar capacity readout never disagree about an unknown model.

// Default main model when LLAMACPP_MODEL isn't set: the one curated small
// model, same for every perf profile and every machine. `hardware`/`profile`
// params are kept so call sites don't need to change shape, but no longer
// affect which model is picked.
export function defaultMainModelHf(env, _hardware, _profile) {
  return defaultLocalModel(env);
}

// Keep config-source discovery separate from preset rendering so additional
// opt-in llama.cpp consumers can be added here without coupling the builder to
// their call sites.
export function collectExtraLlamaCppModels(env = process.env) {
  const raw = env.WIKI_REFRESH_PROVIDER;
  if (typeof raw !== "string") return [];
  const [provider, ...modelParts] = raw.trim().split(":");
  const model = modelParts.join(":").trim();
  return provider?.toLowerCase() === "llamacpp" && model ? [model] : [];
}

// LLAMACPP_THREADS → a global `threads = N` line. llama.cpp otherwise sizes its
// thread pool from the cores it sees, which in a CPU-limited container is the
// host's full count, not the limit (a 3-core k8s cap on a 4-core Pi still got 4
// threads contending for 3 cores' quota). Only a positive whole number counts;
// anything else falls back to llama.cpp's own pick.
export function threadsPresetLines(env = process.env) {
  const raw = String(env.LLAMACPP_THREADS ?? "").trim();
  if (!/^\d+$/.test(raw)) return [];
  const n = parseInt(raw, 10);
  return n > 0 ? [`threads = ${n}`] : [];
}

export async function buildModelsPreset(env = process.env, hardware = {}) {
  const profile   = resolvePerfProfile(env);
  const cachePolicy = resolveKvCachePolicy(profile);
  const mainModel = env.LLAMACPP_MODEL || defaultMainModelHf(env, hardware, profile);
  const vlmModel  = DEFAULT_LOCAL_MODEL;
  const extraModels = collectExtraLlamaCppModels(env);
  const capsEnv = hardware.modelCacheDir ? { ...env, LLAMA_CACHE: hardware.modelCacheDir } : env;
  const mainCaps = await modelCapabilities(mainModel, capsEnv);
  const omitVlm = mainCaps.vision || !usesLocalVision(env);
  const swapVlm = !omitVlm && !mainPlusVlmFit(mainModel, vlmModel, env, hardware, profile);

  const lines = ["[*]", "jinja = true", `parallel = ${LLAMACPP_SLOTS}`, "kv-unified = true", ...threadsPresetLines(env)];
  if (profile === "fast-low-vram" || swapVlm) {
    lines.push("models-max = 1");
  }
  if (cachePolicy.forceFlashAttention) {
    lines.push("flash-attn = true");
  }
  lines.push("");

  const emit = (alias, name, extra = {}) => emitModelSection(lines, cachePolicy, env, hardware, profile, alias, name, extra);
  const emittedModels = new Set();
  const emitOnce = (alias, name, extra) => {
    if (emittedModels.has(name)) return;
    emittedModels.add(name);
    emit(alias, name, extra);
  };
  emitOnce(LLAMACPP_MAIN_ALIAS, mainModel, { chatTemplateFile: lateToolsTemplateFor(mainModel, env, hardware) });
  if (!omitVlm) {
    emittedModels.add(vlmModel);
    emit(LLAMACPP_VLM_ALIAS, vlmModel, {
      mmproj: hasCachedMmproj(vlmModel, hardware.modelCacheDir ?? resolveModelCacheDir(env)) || undefined,
      ctxOpts: { ceiling: VLM_BRIDGE_CTX_CEILING },
    });
  }
  for (const model of extraModels) emitOnce(model, model);

  return lines.join("\n") + "\n";
}

function lateToolsTemplateFor(model, env, hardware) {
  const written = writeLateToolsTemplate(model, {
    cacheRoot: hardware.modelCacheDir ?? resolveModelCacheDir(env),
    dir: hardware.templateDir ?? `${PRESET_DIR}/templates`,
  });
  if (written) logger.info(`🦙 late-tools chat template (${written.family}) for ${model}`);
  else logger.info(`🦙 no late-tools chat template for ${model}: tool loads rewrite the prompt start`);
  return written?.path;
}

function emitModelSection(lines, cachePolicy, env, hardware, profile, alias, name, extra = {}) {
  lines.push(`[${alias}]`);
  lines.push(`hf-repo = ${name}`);
  lines.push(`ctx-size = ${serveCtxFor(name, env, hardware, profile, extra.ctxOpts)}`);
  if (extra.mmproj) lines.push(`mmproj = ${extra.mmproj}`);
  if (extra.chatTemplateFile) lines.push(`chat-template-file = ${extra.chatTemplateFile}`);
  if (alias !== LLAMACPP_VLM_ALIAS) lines.push(...mtpPresetLines(name, env, hardware));
  if (cachePolicy.cacheTypeK !== "f16" || cachePolicy.cacheTypeV !== "f16") {
    lines.push(`cache-type-k = ${cachePolicy.cacheTypeK}`);
    lines.push(`cache-type-v = ${cachePolicy.cacheTypeV}`);
    if (profile === "fast-low-vram" && factsForHf(name)?.architecture === "moe") {
      lines.push("n-cpu-moe = 999");
    }
  }
  lines.push("");
}

// WS4: a vision-only preset for on-demand boot when a cloud text-only
// provider needs the local vision bridge (ensureVisionEngine in
// startLlamaCpp.js). Just the bridge model, no main model, so a cloud
// install's first image upload starts the smallest thing that can look.
export function buildVisionOnlyPreset(env = process.env, hardware = {}) {
  const profile = resolvePerfProfile(env);
  const cachePolicy = resolveKvCachePolicy(profile);
  const vlmModel = DEFAULT_LOCAL_MODEL; // always the curated default — see buildModelsPreset's comment
  const lines = ["[*]", "jinja = true", "parallel = 1", ...threadsPresetLines(env), ""];
  emitModelSection(lines, cachePolicy, env, hardware, profile, LLAMACPP_VLM_ALIAS, vlmModel, {
    mmproj: hasCachedMmproj(vlmModel, hardware.modelCacheDir ?? resolveModelCacheDir(env)) || undefined,
    ctxOpts: { ceiling: VLM_BRIDGE_CTX_CEILING },
  });
  return lines.join("\n") + "\n";
}
