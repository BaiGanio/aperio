import { execFileSync } from "child_process";
import { resolveLlamaCppCommand } from "../llamacppBinary.js";
import logger from "../logger.js";
import { hasCachedMtpDrafter } from "../ggufModelFacts.js";
import { resolveModelCacheDir } from "../modelCache.js";
import { modelFactsFor } from "./sizing.js";
import { MTP_DRAFT_TOKENS } from "./slots.js";

const HELP_TIMEOUT_MS = 5_000;
const HELP_MAX_BYTES = 4 * 1024 * 1024;
const helpAnswers = new Map();

export function serverKnowsMtp(command = resolveLlamaCppCommand(), run = execFileSync) {
  if (!helpAnswers.has(command)) helpAnswers.set(command, helpMentionsMtp(command, run));
  return helpAnswers.get(command);
}

function helpMentionsMtp(command, run) {
  try {
    return String(run(command, ["--help"], { timeout: HELP_TIMEOUT_MS, maxBuffer: HELP_MAX_BYTES, stdio: ["ignore", "pipe", "ignore"] })).includes("draft-mtp");
  } catch {
    return false;
  }
}

export function mtpDisabledByConfig(env = process.env) {
  return String(env.LLAMACPP_MTP ?? "").trim().toLowerCase() === "off";
}

export function supportsMtp(model, env = process.env, hardware = {}) {
  return modelFactsFor(model, hardware, env).mtpHead === true
    || hasCachedMtpDrafter(model, hardware.modelCacheDir ?? resolveModelCacheDir(env)) !== null;
}

export function mtpPresetLines(model, env = process.env, hardware = {}) {
  if (mtpDisabledByConfig(env) || !supportsMtp(model, env, hardware)) return [];
  if (!(hardware.serverKnowsMtp ?? serverKnowsMtp)()) {
    logger.info(`🦙 ${model} can draft with MTP, but this llama-server cannot: update llama.cpp for faster code`);
    return [];
  }
  return ["spec-type = draft-mtp", `spec-draft-n-max = ${MTP_DRAFT_TOKENS}`];
}
