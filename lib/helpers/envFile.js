// envFile.js — generate a valid .env from the setup wizard's choices.
//
// The .env is the user's holy grail: the wizard never overwrites an existing
// one. It only CREATES a .env on a true first run, seeded from .env.example so
// the shipped active profile and its helpful comments survive intact. Wizard
// choices — including provider credentials — are persisted to DB settings
// instead (lib/helpers/setupPending.js, #252), so user secrets never land in
// the file. After that, non-coders change settings via the web UI (→ DB) and
// code users hand-edit .env.
import { readFileSync, writeFileSync, existsSync, chmodSync } from "fs";
import { isCloudProvider } from "../providers/index.js";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { isLite } from "../config.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");
const ENV_PATH = resolve(ROOT, ".env");
const EXAMPLE_PATH = resolve(ROOT, ".env.example");

const VALID_PROVIDERS = new Set(["anthropic", "deepseek", "gemini", "llamacpp", "codex"]);

// Serialize a value for .env: strip newlines/control chars so a value can't
// inject extra `KEY=...` lines, escape backslashes then double-quotes, and
// always wrap in quotes so spaces/`#`/`$` stay literal.
export function envQuote(value) {
  const clean = String(value)
    .replace(/[\r\n]+/g, " ")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
  return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// Replace the first uncommented `KEY=...` line, else append the assignment.
// Function replacers keep `$` in the value from being read as a backreference.
export function setKey(content, key, value) {
  const safe = envQuote(value);
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(content)) return content.replace(re, () => `${key}=${safe}`);
  return content.replace(/\n*$/, () => `\n${key}=${safe}\n`);
}

function writeEnv(envPath, content) {
  writeFileSync(envPath, content, { mode: 0o600 });
  try { chmodSync(envPath, 0o600); } catch {}
  return envPath;
}

export function writeEnvFromWizard({ provider, apiKey, model, port }, { envPath = ENV_PATH, examplePath = EXAMPLE_PATH } = {}) {
  if (existsSync(envPath)) return envPath;

  provider = String(provider || "").toLowerCase();
  if (!VALID_PROVIDERS.has(provider)) {
    throw new Error(`Unknown provider: ${provider}`);
  }

  const isCloud = isCloudProvider(provider);
  if (isCloud && provider !== "codex" && !apiKey?.trim()) {
    throw new Error(`${provider} requires an API key`);
  }
  if (!isCloud && !model?.trim()) {
    throw new Error(`${provider} requires a model`);
  }

  let out = existsSync(examplePath) ? readFileSync(examplePath, "utf8") : "";
  if (port) out = setKey(out, "PORT", String(port));
  if (isLite()) out = setKey(out, "APERIO_LITE", "on");

  return writeEnv(envPath, out);
}
