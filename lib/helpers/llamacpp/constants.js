import { varDir } from "../runtimeRoot.js";

export const LLAMACPP_PORT     = process.env.LLAMACPP_PORT || "8080";
export const LLAMACPP_BASE_URL = process.env.LLAMACPP_BASE_URL ?? `http://127.0.0.1:${LLAMACPP_PORT}`;
export const MAX_WAIT_MS       = 30_000; // GGUF weight-loading can outrun Ollama's 15 s
export const KILL_TIMEOUT_MS   = 5_000;
export const POLL_MS           = 500;
export const vlmTimeoutMs = () => Number(process.env.LLAMACPP_VLM_TIMEOUT_MS) || 300_000;
export const PRESET_DIR        = process.env.APERIO_LLAMACPP_RUNTIME_DIR || varDir("llamacpp");
// Port-specific state file so two Aperio processes with different
// LLAMACPP_PORT values never share (and potentially reap) each other's
// llama-server state — each port owns its own record.
export const STATE_FILE        = `${PRESET_DIR}/state-${LLAMACPP_PORT}.json`;
export const PRESET_PATH       = `${PRESET_DIR}/models.ini`;
export const SERVER_LOG_PATH   = `${PRESET_DIR}/server.log`;
export { LLAMACPP_SLOTS } from "./slots.js";
export const LLAMACPP_CHAT_SLOT = 0;
export const LLAMACPP_BACKGROUND_SLOT = 1;
export const backgroundSlotFields = providerName => providerName === "llamacpp" ? { id_slot: LLAMACPP_BACKGROUND_SLOT } : {};
