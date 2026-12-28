import { configText, isOn } from "../config.js";
import { isContainer } from "./container.js";

const SANDBOX_PLATFORMS = new Set(["darwin", "linux"]);

export function sandboxWanted({ mode = configText("APERIO_SANDBOX"), platform = process.platform, container = isContainer() } = {}) {
  if (mode === "on") return true;
  return mode === "auto" && SANDBOX_PLATFORMS.has(platform) && !container;
}

export function askBeforeRun({ mode = configText("APERIO_SANDBOX"), platform = process.platform, container = isContainer() } = {}) {
  return mode !== "off" && !sandboxWanted({ mode, platform, container });
}

export function shellSetting(raw = configText("APERIO_ENABLE_SHELL")) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value || value === "auto") return "auto";
  return isOn(value) ? "on" : "off";
}

export function shellAsksInContainer({ container = isContainer(), ...options } = {}) {
  return container && askBeforeRun({ ...options, container });
}

export function shellOffered(options) {
  const setting = shellSetting();
  return setting === "on" || (setting === "auto" && (sandboxWanted(options) || shellAsksInContainer(options)));
}
