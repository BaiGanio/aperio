import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { AsyncLocalStorage } from "async_hooks";
import { homedir } from "os";
import { basename, dirname, join } from "path";
import { existsSync, lstatSync, mkdirSync, readdirSync, unlinkSync } from "fs";
import { spawn, spawnSync } from "child_process";
import { configText } from "../../../lib/config.js";
import { askBeforeRun, sandboxWanted, shellAsksInContainer, shellSetting } from "../../../lib/helpers/sandboxMode.js";
import { VENV_DIR } from "../../../lib/helpers/capabilities.js";
import { DATA_DIR, ownRoots, privateFilePrefixes } from "../../../lib/helpers/privateData.js";
import { getActivePaths, getWritablePaths, realpathSafe, secretPathPatterns } from "../../../lib/routes/paths.js";
import { scriptChildEnv } from "./childEnv.js";
import { gitCreateLaunch } from "./gitCreate.js";
import { disarmPlantedGit, existingGitDenies, gitWriteDenies, guardGitEntryOnly, scanGitEntries } from "./gitGuard.js";
import { askNetwork } from "./netAsk.js";
import logger from "../../../lib/helpers/logger.js";

export const HOME_SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".config/gh", ".kube", ".docker", ".aperio", "Library/Keychains"];
const HOME_RUNTIME_DIRS = [".nvm", ".volta", ".asdf", ".pyenv", ".bun", ".local/bin", ".local/lib", "Library/Python"];
const MAC_READ_FILES = [".CFUserTextEncoding", "Library/Preferences/.GlobalPreferences.plist", "Library/Preferences/.GlobalPreferences_m.plist"];
const GIT_READ_FILES = [".config/git/ignore", ".config/git/attributes"];

export class SandboxUnavailableError extends Error {}

const unique = (list) => [...new Set(list)];
const within = (path, dir) => path === dir || path.startsWith(`${dir}/`);

export function carveDeny(dir, keep, listDir) {
  const inside = keep.filter((path) => within(path, dir));
  if (!inside.length) return [dir];
  if (inside.includes(dir)) return [];
  let names;
  try {
    names = listDir(dir);
  } catch {
    return [dir];
  }
  return names.flatMap((name) => carveDeny(join(dir, name), inside, listDir));
}

function filesStartingWith(path, listDir) {
  try {
    return listDir(dirname(path)).filter((name) => name.startsWith(basename(path))).map((name) => join(dirname(path), name));
  } catch {
    return [];
  }
}

export function sandboxPolicy({ platform, home, ownRoots, dataFiles, readRoots, writeRoots, tmpDir, runtimeDirs, gitPaths, secretPatterns, listDir = readdirSync, exists = existsSync }) {
  const roots = unique([...readRoots, ...writeRoots]);
  const hiddenVar = (dir) => platform === "darwin" ? carveDeny(dir, [...roots, tmpDir, ...runtimeDirs], listDir) : [dir];
  const denyRead = unique([
    home,
    ...ownRoots.filter((root) => root !== "/").flatMap((root) => [...(roots.includes(root) ? [] : [root]), join(root, DATA_DIR), ...hiddenVar(join(root, "var"))]),
    ...dataFiles.map((file) => `${file}*`),
    ...(platform === "darwin" ? ["/Volumes"] : []),
    ...HOME_SECRET_DIRS.map((dir) => join(home, dir)),
    ...roots.flatMap((root) => secretPatterns.map((pattern) => `${root}/${pattern}`)),
  ]);
  const allowRead = unique([
    ...roots,
    tmpDir,
    ...runtimeDirs,
    ...[...GIT_READ_FILES, ...(platform === "darwin" ? MAC_READ_FILES : [])].map((file) => join(home, file)).filter((file) => exists(file)),
  ]);
  const allowWrite = unique([...writeRoots, tmpDir]);
  const denyWrite = platform === "darwin"
    ? [...gitWriteDenies(writeRoots), ...dataFiles.map((file) => `${file}*`)]
    : [...gitPaths, ...dataFiles.flatMap((file) => filesStartingWith(file, listDir))].map((path) => ({ path, literal: true }));
  return { denyRead, allowRead, allowWrite, denyWrite };
}

export function quoteArgv(argv) {
  return argv.map((arg) => `'${String(arg).replace(/'/g, "'\\''")}'`).join(" ");
}

function sandboxSecretPatterns() {
  return secretPathPatterns().filter((pattern) => pattern !== "**/*.pem");
}

function ownFolder(path) {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found && !found.isDirectory()) unlinkSync(path);
  mkdirSync(path, { recursive: true });
  return path;
}

export function prepareTempFolder(workspace) {
  const tmpDir = ownFolder(join(workspace, ".sandbox-tmp"));
  ownFolder(join(tmpDir, "git-template"));
  return tmpDir;
}

async function currentPolicy() {
  const home = await realpathSafe(homedir());
  const base = await realpathSafe(process.cwd());
  const readRoots = await Promise.all(getActivePaths().readPaths.map(realpathSafe));
  const writeRoots = await Promise.all(getWritablePaths().map(realpathSafe));
  const tmpDir = prepareTempFolder(writeRoots[0]);
  const aperioCode = ["skills", "node_modules", "package.json"].map((name) => join(base, name));
  const runtimeDirs = [dirname(dirname(process.execPath)), VENV_DIR, ...aperioCode, ...HOME_RUNTIME_DIRS.map((dir) => join(home, dir))].filter(existsSync);
  const gitBefore = process.platform === "darwin" ? null : scanGitEntries(writeRoots);
  const gitPaths = gitBefore ? existingGitDenies(gitBefore) : [];
  const policy = sandboxPolicy({ platform: process.platform, home, ownRoots: ownRoots(), dataFiles: privateFilePrefixes(), readRoots, writeRoots, tmpDir, runtimeDirs, gitPaths, secretPatterns: sandboxSecretPatterns() });
  return { policy, tmpDir, disarmGit: () => (gitBefore ? disarmPlantedGit(writeRoots, gitBefore) : []) };
}

function allowedDomains() {
  return configText("APERIO_SANDBOX_ALLOWED_DOMAINS").split(",").map((domain) => domain.trim()).filter(Boolean);
}

async function probeSandbox() {
  const wrapped = await SandboxManager.wrapWithSandboxArgv("true", undefined, undefined, undefined, process.cwd());
  await new Promise((resolve, reject) => {
    const child = spawn(wrapped.argv[0], wrapped.argv.slice(1), { env: scriptChildEnv(), stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (err) => reject(new SandboxUnavailableError(err.message)));
    child.on("close", (code) => code === 0
      ? resolve()
      : reject(new SandboxUnavailableError(`the OS sandbox does not work here: ${stderr.trim() || `exit ${code}`}`)));
  });
}

let started = null;

function startSandbox() {
  started ??= (async () => {
    if (!SandboxManager.isSupportedPlatform()) throw new SandboxUnavailableError("this system has no supported OS sandbox");
    const deps = SandboxManager.checkDependencies();
    if (deps.errors.length) throw new SandboxUnavailableError(`missing sandbox tools: ${deps.errors.join("; ")}`);
    await SandboxManager.initialize({
      network: { allowedDomains: allowedDomains(), deniedDomains: [] },
      filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
    }, askNetwork, true);
    await probeSandbox();
  })().catch(async (err) => {
    started = null;
    await SandboxManager.reset().catch(() => {});
    throw err instanceof SandboxUnavailableError ? err : new SandboxUnavailableError(err.message);
  });
  return started;
}

export async function sandboxAvailable() {
  try {
    await startSandbox();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

let unavailable = null;
const grantStore = new AsyncLocalStorage();

export function withGrants(grants, fn) {
  return grantStore.run(grants, fn);
}
let identity = null;

export function gitIdentity(read = (key) => spawnSync("git", ["config", "--global", "--get", key], { encoding: "utf8", env: scriptChildEnv(), timeout: 3000 })) {
  identity ??= Object.fromEntries(["name", "email"].flatMap((field) => {
    const result = read(`user.${field}`);
    const value = result?.status === 0 ? result.stdout.trim() : "";
    const upper = field.toUpperCase();
    return value ? [[`GIT_AUTHOR_${upper}`, value], [`GIT_COMMITTER_${upper}`, value]] : [];
  }));
  return identity;
}

export function resetGitIdentity() {
  identity = null;
}

export async function askReason() {
  if (askBeforeRun()) return "on this machine there is no OS sandbox";
  const mode = configText("APERIO_SANDBOX");
  if (mode !== "auto" || !sandboxWanted({ mode }) || await sandboxReady(mode)) return null;
  return `the OS sandbox cannot start (${unavailable}). Install what is missing and restart Aperio to run scripts without this question`;
}

async function sandboxReady(mode) {
  if (mode !== "on" && unavailable) return false;
  try {
    await startSandbox();
    return true;
  } catch (err) {
    if (mode === "on") throw err;
    unavailable = err.message;
    logger.warn(`[sandbox] not active, the user is asked before each script: ${err.message}`);
    return false;
  }
}

export async function shellAllowed() {
  const setting = shellSetting();
  if (setting !== "auto") return { ok: setting === "on", reason: "APERIO_ENABLE_SHELL is off" };
  const mode = configText("APERIO_SANDBOX");
  if (shellAsksInContainer({ mode })) return { ok: true };
  if (!sandboxWanted({ mode })) return { ok: false, reason: "the OS sandbox is off on this machine, and the shell is on by default only inside it" };
  try {
    if (await sandboxReady(mode)) return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
  return { ok: false, reason: `the OS sandbox cannot start here (${unavailable}), and the shell is on by default only inside it` };
}

export async function launchSpec(argv, cwd) {
  const outside = gitCreateLaunch(argv);
  if (outside) return outside;
  const mode = configText("APERIO_SANDBOX");
  if (!sandboxWanted({ mode }) || !(await sandboxReady(mode))) {
    return { file: argv[0], args: argv.slice(1), env: scriptChildEnv(), sandboxed: false };
  }
  const { policy, tmpDir, disarmGit } = await currentPolicy();
  const grants = grantStore.getStore();
  if (grants) {
    policy.allowRead.push(...grants.read, ...grants.write);
    policy.allowWrite.push(...grants.write);
    if (process.platform === "darwin") policy.denyWrite.push(...gitWriteDenies(grants.write));
  }
  const command = quoteArgv(argv);
  let wrapped;
  try {
    wrapped = await SandboxManager.wrapWithSandboxArgv(command, undefined, { filesystem: policy }, undefined, cwd);
  } catch (err) {
    throw new SandboxUnavailableError(err.message);
  }
  return {
    file: wrapped.argv[0],
    args: process.platform === "darwin" ? wrapped.argv.slice(1).map(guardGitEntryOnly) : wrapped.argv.slice(1),
    env: {
      ...scriptChildEnv(),
      ...gitIdentity(),
      TMPDIR: tmpDir,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TEMPLATE_DIR: join(tmpDir, "git-template"),
      NODE_USE_ENV_PROXY: "1",
    },
    sandboxed: true,
    command,
    disarmGit,
  };
}

const HARMLESS_VIOLATION = /\) deny\(\d+\) (sysctl-read|system-info) /;

export function dropHarmlessViolations(text) {
  return text.replace(/\n?<sandbox_violations>\n?([\s\S]*?)<\/sandbox_violations>/g, (_block, body) => {
    const kept = body.split("\n").filter((line) => line.trim() && !HARMLESS_VIOLATION.test(line));
    return kept.length ? `\n<sandbox_violations>\n${kept.join("\n")}\n</sandbox_violations>` : "";
  }).trimEnd();
}

export function sandboxReport(launches, stderr) {
  const sandboxed = launches.filter((launch) => launch.sandboxed);
  if (!sandboxed.length) return stderr;
  SandboxManager.cleanupAfterCommand();
  const warnings = sandboxed.flatMap((launch) => launch.disarmGit());
  const report = dropHarmlessViolations(sandboxed.reduce((text, launch) => SandboxManager.annotateStderrWithSandboxFailures(launch.command, text), stderr));
  return [report, ...warnings].filter(Boolean).join("\n");
}
