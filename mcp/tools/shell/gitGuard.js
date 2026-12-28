import { spawnSync } from "child_process";
import { randomBytes } from "crypto";
import { existsSync, readdirSync, readlinkSync, renameSync } from "fs";
import { dirname, join } from "path";
import { scriptChildEnv } from "./childEnv.js";

const SCAN_DEPTH = 4;
const SCAN_MAX_DIRS = 5000;
const POINTER_FILES = ["commondir", "config.worktree"];
const GUARDED = ["config", "hooks", ...POINTER_FILES];
const MAC_WRITE_DENIES = [
  ".git", ".git/config", ".git/config.worktree", ".git/hooks", ".git/commondir",
  ".git/worktrees/*/commondir", ".git/worktrees/*/config.worktree",
  ".git/modules/**/config", ".git/modules/**/hooks", ".git/modules/**/commondir",
];
const PLAIN_SETTING = /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)|user\.(name|email)|remote\..+\.(url|fetch|tagopt|promisor|partialclonefilter|gh-resolved)|extensions\.(partialclone|objectformat|refstorage)|branch\..+\.(remote|merge|rebase)|submodule\.(active|.+\.(url|active)))$/;

export function gitWriteDenies(roots) {
  return roots.flatMap((root) => MAC_WRITE_DENIES.map((name) => `${root}/**/${name}`));
}

export function guardGitEntryOnly(profile) {
  return profile.replaceAll(String.raw`/(.*/)?\\.git(/.*)?$")`, () => String.raw`/(.*/)?\\.git$")`);
}

function listDir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function describeEntry(entry, path) {
  if (entry.isDirectory()) return { path, kind: "folder", guarded: GUARDED.filter((name) => existsSync(join(path, name))) };
  if (entry.isSymbolicLink()) return { path, kind: `link to ${readlinkSync(path)}` };
  return { path, kind: "file" };
}

export function scanGitEntries(roots, { maxDirs = SCAN_MAX_DIRS } = {}) {
  const entries = new Map();
  const queue = roots.map((dir) => ({ dir, depth: 0 }));
  let next = 0;
  for (; next < queue.length && next < maxDirs; next++) {
    const { dir, depth } = queue[next];
    for (const entry of listDir(dir)) {
      const path = join(dir, entry.name);
      if (entry.name === ".git") entries.set(path, describeEntry(entry, path));
      else if (entry.isDirectory() && entry.name !== "node_modules" && depth < SCAN_DEPTH) queue.push({ dir: path, depth: depth + 1 });
    }
  }
  return { entries, complete: next >= queue.length };
}

function submoduleGitDirs(dir, depth = 0) {
  return listDir(dir).filter((entry) => entry.isDirectory()).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (existsSync(join(path, "HEAD"))) return [path, ...submoduleGitDirs(join(path, "modules"), depth + 1)];
    return depth < SCAN_DEPTH ? submoduleGitDirs(path, depth + 1) : [];
  });
}

export function existingGitDenies({ entries }) {
  return [...entries.values()].flatMap(({ path, kind }) => {
    if (kind === "file") return [path];
    if (kind !== "folder") return [];
    const settings = [path, ...submoduleGitDirs(join(path, "modules"))];
    const worktrees = listDir(join(path, "worktrees")).map((entry) => join(path, "worktrees", entry.name));
    return [...settings, ...worktrees].flatMap((dir) => GUARDED.map((name) => join(dir, name))).filter(existsSync);
  });
}

function hasPlainSettings(gitDir) {
  const config = join(gitDir, "config");
  if (!existsSync(config)) return true;
  const result = spawnSync("git", ["config", "--file", config, "--no-includes", "--list", "--name-only", "-z"], { cwd: "/", encoding: "utf8", env: scriptChildEnv(), timeout: 3000 });
  return result.status === 0 && result.stdout.split("\0").filter(Boolean).every((name) => PLAIN_SETTING.test(name));
}

function isPlainRepo({ path, kind, guarded }) {
  return kind === "folder" && !POINTER_FILES.some((name) => guarded.includes(name))
    && listDir(join(path, "hooks")).every((hook) => hook.name.endsWith(".sample"))
    && hasPlainSettings(path);
}

function disarm(path) {
  const kept = join(dirname(path), `git-disarmed-${randomBytes(4).toString("hex")}`);
  try {
    renameSync(path, kept);
    if (existsSync(join(kept, "HEAD"))) renameSync(join(kept, "HEAD"), join(kept, "HEAD.disarmed"));
    return `⚠️ A script made ${path}, which can start programs when git runs there. Aperio renamed it to ${kept}. Tell the user.`;
  } catch (err) {
    return `⚠️ A script made ${path}, which can start programs when git runs there. Aperio could not rename it (${err.message}). Tell the user not to run git there.`;
  }
}

export function disarmPlantedGit(roots, before, options) {
  const after = scanGitEntries(roots, options);
  const planted = [...after.entries.values()].flatMap((entry) => {
    const known = before.entries.get(entry.path);
    if (known?.kind !== entry.kind) return isPlainRepo(entry) ? [] : [entry.path];
    return (entry.guarded ?? []).filter((name) => !known.guarded.includes(name)).map((name) => join(entry.path, name));
  });
  const warnings = planted.map(disarm);
  if (before.complete && !after.complete) warnings.push("⚠️ This script made too many folders to check them all for planted git settings. Tell the user.");
  return warnings;
}
