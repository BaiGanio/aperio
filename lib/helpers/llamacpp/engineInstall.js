import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findProgram, llamaCppBinaryName, resolveLlamaCppCommand, resolveLlamaCppVendorDir } from "../llamacppBinary.js";
import { isInside } from "../../routes/paths.js";

const ENGINE = JSON.parse(readFileSync(new URL("./engine-release.json", import.meta.url), "utf8"));
export const ENGINE_BUILD = ENGINE.build;
const FIRST_BUNDLED_BUILD = 9938;
const RELEASE_URL = `https://github.com/ggml-org/llama.cpp/releases/download/${ENGINE_BUILD}`;
const STAMP_FILE = ".aperio-engine.json";
const INCOMING_DIR = ".incoming";
const PREVIOUS_DIR = ".previous";
const CONNECT_TIMEOUT_S = 10;
const DOWNLOAD_TIMEOUT_S = 900;
const ENGINE_FILE = /^(lib)?(ggml|llama|mtmd)([.-]|$)/;

export function enginePackage(platform = process.platform, arch = process.arch) {
  const found = ENGINE.packages[`${platform}-${arch}`];
  if (!found) throw new Error(`llama.cpp has no ready engine for ${platform} ${arch}. Install llama-server yourself and start Aperio again.`);
  return { sha: found.sha, size: `${Math.round(found.bytes / 1024 ** 2)} MB`, url: `${RELEASE_URL}/llama-${ENGINE_BUILD}-${found.file}` };
}

export function engineArchiveName(platform = process.platform) {
  return platform === "win32" ? "llamacpp-engine.zip" : "llamacpp-engine.tgz";
}

function assertChecksum(path, expected) {
  const got = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (got !== expected) throw new Error("llama.cpp checksum mismatch — refusing to install");
}

async function fetchTarball({ url, sha, archive, dir }, run) {
  await run("curl", ["-fL", "--connect-timeout", String(CONNECT_TIMEOUT_S), "--max-time", String(DOWNLOAD_TIMEOUT_S), url, "-o", archive]);
  assertChecksum(archive, sha);
  await run("tar", ["-xzf", archive, "-C", dir, "--strip-components=1"]);
  chmodSync(join(dir, "llama-server"), 0o755);
}

async function fetchZip({ url, sha, archive, dir }, run) {
  const env = { ...process.env, APERIO_ZIP_URL: url, APERIO_ZIP: archive, APERIO_ZIP_DEST: dir };
  const powershell = command => run("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], { env });
  await powershell(`Invoke-WebRequest -Uri $env:APERIO_ZIP_URL -OutFile $env:APERIO_ZIP -TimeoutSec ${DOWNLOAD_TIMEOUT_S}`);
  assertChecksum(archive, sha);
  await powershell("Expand-Archive -LiteralPath $env:APERIO_ZIP -DestinationPath $env:APERIO_ZIP_DEST -Force");
}

function emptyDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

function swapIn(incoming, vendorDir) {
  const previous = join(vendorDir, PREVIOUS_DIR);
  emptyDir(previous);
  const started = [];
  try {
    for (const name of readdirSync(incoming)) {
      if (existsSync(join(vendorDir, name))) renameSync(join(vendorDir, name), join(previous, name));
      started.push(name);
      renameSync(join(incoming, name), join(vendorDir, name));
    }
  } catch (error) {
    for (const name of started) {
      rmSync(join(vendorDir, name), { recursive: true, force: true });
      if (existsSync(join(previous, name))) renameSync(join(previous, name), join(vendorDir, name));
    }
    throw error;
  }
  return started;
}

function readStamp(vendorDir) {
  try {
    return JSON.parse(readFileSync(join(vendorDir, STAMP_FILE), "utf8"));
  } catch {
    return null;
  }
}

function removeOldFiles(vendorDir, oldFiles, newFiles) {
  for (const name of oldFiles.filter(old => !newFiles.includes(old))) rmSync(join(vendorDir, name), { recursive: true, force: true });
}

function tidy(...paths) {
  for (const path of paths) {
    try { rmSync(path, { recursive: true, force: true }); } catch { continue; }
  }
}

export async function installEngine({ vendorDir, archive, run, pkg = enginePackage(), platform = process.platform }) {
  const incoming = join(vendorDir, INCOMING_DIR);
  emptyDir(incoming);
  try {
    await (platform === "win32" ? fetchZip : fetchTarball)({ ...pkg, archive, dir: incoming }, run);
    await run(join(incoming, llamaCppBinaryName(platform)), ["--version"]);
    const oldFiles = readStamp(vendorDir)?.files ?? readdirSync(vendorDir).filter(name => ENGINE_FILE.test(name));
    const files = swapIn(incoming, vendorDir);
    removeOldFiles(vendorDir, oldFiles, files);
    writeFileSync(join(vendorDir, STAMP_FILE), JSON.stringify({ build: ENGINE_BUILD, files }));
  } finally {
    tidy(incoming, archive, join(vendorDir, PREVIOUS_DIR));
  }
}

export function needsEngineUpdate(vendorDir, readVersion, platform = process.platform) {
  const binary = join(vendorDir, llamaCppBinaryName(platform));
  if (!existsSync(binary)) return false;
  const stamp = readStamp(vendorDir);
  if (stamp) return stamp.build !== ENGINE_BUILD;
  return new RegExp(`\\b${FIRST_BUNDLED_BUILD}\\b`).test(readVersion(binary));
}

function buildNumber(versionText) {
  const found = versionText.match(/\bbuild (\d+)/) ?? versionText.match(/^version: (\d+)\b/m);
  return found ? Number(found[1]) : null;
}

export function oldEngineNotice(readVersion, { find = () => findProgram(resolveLlamaCppCommand()), vendorDir = resolveLlamaCppVendorDir() } = {}) {
  const engine = find();
  if (!engine || isInside(engine, vendorDir)) return null;
  const build = buildNumber(readVersion(engine));
  if (build === null || build >= Number(ENGINE_BUILD.slice(1))) return null;
  const how = /[\\/]Cellar[\\/]/.test(engine) ? "Run: brew upgrade llama.cpp" : "Update it the same way you installed it";
  return `Your llama.cpp (build ${build}) is older than the one Aperio tested (${ENGINE.release}, build ${ENGINE_BUILD.slice(1)}). ${how}.`;
}
