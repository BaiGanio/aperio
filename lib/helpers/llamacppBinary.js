import { existsSync, realpathSync } from "fs";
import { delimiter, isAbsolute, join, resolve } from "path";

export function llamaCppBinaryName(platform = process.platform) {
  return platform === "win32" ? "llama-server.exe" : "llama-server";
}

export function resolveLlamaCppVendorDir(env = process.env, cwd = process.cwd()) {
  return resolve(cwd, env.LLAMACPP_VENDOR_DIR || "vendor/llamacpp");
}

export function resolveLlamaCppCommand({
  env = process.env,
  cwd = process.cwd(),
  platform = process.platform,
  exists = existsSync,
} = {}) {
  const name = llamaCppBinaryName(platform);
  const vendored = resolve(resolveLlamaCppVendorDir(env, cwd), name);
  return exists(vendored) ? vendored : name;
}

export function ensureLlamaCppVendorOnPath({
  env = process.env,
  cwd = process.cwd(),
  platform = process.platform,
  exists = existsSync,
} = {}) {
  const dir = resolveLlamaCppVendorDir(env, cwd);
  if (!exists(resolve(dir, llamaCppBinaryName(platform)))) return false;
  const entries = String(env.PATH || "").split(delimiter).filter(Boolean);
  if (!entries.includes(dir)) env.PATH = [dir, ...entries].join(delimiter);
  return true;
}

export function realPathOrNull(file, realpath = realpathSync) {
  try { return realpath(file); } catch { return null; }
}

export function findProgram(command, { env = process.env, realpath = realpathSync } = {}) {
  const candidates = isAbsolute(command)
    ? [command]
    : String(env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, command));
  for (const candidate of candidates) {
    const real = realPathOrNull(candidate, realpath);
    if (real) return real;
  }
  return null;
}
