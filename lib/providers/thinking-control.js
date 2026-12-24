import { isConfigLocked } from "../config-resolver.js";
import { isLocalProvider } from "./index.js";
import { modelCapabilitiesSync } from "./model-capabilities.js";

const SETTING = "LLAMACPP_THINKING";

export function thinkingDisabledByConfig(env = process.env) {
  return String(env[SETTING] ?? "").trim().toLowerCase() === "off";
}

const positive = (value) => (parseInt(value ?? "0", 10) || 0) > 0;

const CLOUD_SENDS_THINKING = {
  anthropic: (env) => positive(env.ANTHROPIC_THINKING_BUDGET),
  gemini: (env) => positive(env.GEMINI_THINKING_BUDGET),
  codex: (env) => String(env.CODEX_REASONING_SUMMARY ?? "").trim().toLowerCase() !== "none",
  "claude-code": () => false,
};

function localThinkingControl({ model, thinks, env, capabilities, locked }) {
  const caps = capabilities(model);
  if (caps.thinks === true) return { mode: locked(SETTING) ? "env" : "switch", on: !thinkingDisabledByConfig(env) };
  if (thinks) return { mode: "always", on: true };
  return { mode: caps.source === "cache" ? "none" : "unknown", on: false };
}

export function thinkingControl(provider, thinks, {
  env = process.env,
  capabilities = modelCapabilitiesSync,
  locked = isConfigLocked,
} = {}) {
  if (isLocalProvider(provider.name)) {
    return localThinkingControl({ model: provider.model, thinks, env, capabilities, locked });
  }
  const sendsThinking = CLOUD_SENDS_THINKING[provider.name]?.(env) ?? thinks;
  return sendsThinking ? { mode: "cloud", on: true } : { mode: "auto", on: null };
}
