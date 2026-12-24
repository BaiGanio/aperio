import { confirmToken } from "../../../lib/security/confirmToken.js";
import { homedir } from "os";
import { dirname, join } from "path";
import { getActivePaths, getActiveScratchDir, getUserPaths, isInside, isReadPathAllowed, isSecretFile, isWritePathAllowed, runWithPaths, setAllowlist } from "../../../lib/routes/paths.js";
import { sandboxAskTrailer } from "../../../lib/helpers/sandboxAsk.js";
import { HOME_SECRET_DIRS, withGrants } from "./sandbox.js";

const ASK_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 20;
const MAX_PATHS = 5;
const VIOLATION = /^\S+\(\d+\) deny\(\d+\) (file-read-data|file-write-create|file-write-data) (\/.+)$/;
const pending = new Map();

export function blockedPaths(text) {
  const found = new Map();
  for (const block of text.match(/<sandbox_violations>[\s\S]*?<\/sandbox_violations>/g) ?? []) {
    for (const line of block.split("\n")) {
      const match = line.trim().match(VIOLATION);
      if (!match) continue;
      const write = match[1] !== "file-read-data";
      found.set(match[2], (found.get(match[2]) ?? false) || write);
    }
  }
  return [...found].map(([path, write]) => ({ path, write }));
}

export async function askablePaths(found, { home = homedir(), base = process.cwd() } = {}) {
  const off = [join(base, "var"), ...HOME_SECRET_DIRS.map((dir) => join(home, dir))];
  const out = [];
  for (const { path, write } of found) {
    if (isSecretFile(path) || /(^|\/)\.git(\/|$)/.test(path) || off.some((dir) => isInside(path, dir))) continue;
    if (write ? await isWritePathAllowed(path) : await isReadPathAllowed(path)) continue;
    out.push({ path, write });
    if (out.length === MAX_PATHS) break;
  }
  return out;
}

export function folderToOffer(paths, { home = homedir(), base = process.cwd() } = {}) {
  const folder = dirname(paths[0].path);
  if (!paths.every(({ path }) => isInside(path, folder))) return null;
  if (folder.split("/").filter(Boolean).length < 2 || isInside(home, folder) || isInside(base, folder)) return null;
  return folder;
}

function prune(now = Date.now()) {
  for (const [token, entry] of pending) if (entry.expiresAt <= now) pending.delete(token);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value);
}

function remember(entry) {
  prune();
  const token = confirmToken("sbx");
  const { readPaths, writePaths } = getActivePaths();
  pending.set(token, { ...entry, readPaths, writePaths, scratch: getActiveScratchDir(), expiresAt: Date.now() + ASK_TTL_MS });
  return token;
}

const runTarget = (tool, args) => tool === "run_shell"
  ? (args?.command ?? (args?.steps ?? []).map((step) => [step.program, ...(step.args ?? [])].join(" ")).join(" ; "))
  : [args?.script, ...(args?.args ?? [])].filter(Boolean).join(" ");

export function offerRunAsk({ tool, args, handler }) {
  const target = runTarget(tool, args);
  const token = remember({ tool, args, handler, paths: [], folder: null, kind: "run" });
  const text = `⏸️ Nothing ran yet: on this machine there is no OS sandbox, so the user is asked before each script runs.\nTarget: ${target}`;
  return { content: [{ type: "text", text: text + sandboxAskTrailer({ token, paths: [], folder: null, kind: "run", target }) }] };
}

export async function offerSandboxAsk({ tool, args, handler, text }) {
  const found = blockedPaths(text);
  if (!found.length) return text;
  const paths = await askablePaths(found);
  if (!paths.length) return text;
  const folder = folderToOffer(paths);
  const token = remember({ tool, args, handler, paths, folder, kind: "files" });
  return text + sandboxAskTrailer({ token, paths, folder });
}

const firstText = (result) => result?.content?.find((block) => block?.type === "text")?.text ?? "";

export async function decideSandboxAsk(token, choice) {
  prune();
  const entry = pending.get(token);
  pending.delete(token);
  if (!entry) return { text: "❌ This request expired or was already answered. Nothing ran again." };
  if (entry.kind === "run") {
    if (choice === "deny") return { text: "Not run: the user said no." };
    const result = await runWithPaths(entry.readPaths, entry.writePaths, entry.scratch, () => entry.handler(entry.args));
    return { text: `✅ The user allowed it, and it ran.\n\n${firstText(result)}` };
  }
  const list = entry.paths.map(({ path }) => path).join(", ");
  if (choice === "deny") return { text: `Not allowed: the user said no to ${list}. The script was not run again.` };
  let { readPaths, writePaths } = entry;
  let grants = {
    read: entry.paths.filter(({ write }) => !write).map(({ path }) => path),
    write: entry.paths.filter(({ write }) => write).map(({ path }) => path),
  };
  if (choice === "folder") {
    if (!entry.folder) return { text: "❌ No folder can be added for this request. Nothing ran again." };
    await setAllowlist([...getUserPaths(), entry.folder], "sandbox ask, confirmed by the user");
    readPaths = [...readPaths, entry.folder];
    writePaths = [...writePaths, entry.folder];
    grants = null;
  }
  const result = await runWithPaths(readPaths, writePaths, entry.scratch, () => withGrants(grants, () => entry.handler(entry.args)));
  const head = choice === "folder"
    ? `✅ Added ${entry.folder} to the allowed folders and ran the script again.`
    : `✅ Allowed once (${list}) and ran the script again.`;
  return { text: `${head}\n\n${firstText(result)}`, folder: choice === "folder" ? entry.folder : null };
}
