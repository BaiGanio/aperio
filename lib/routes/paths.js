import path, { resolve, dirname, basename, join, isAbsolute, sep } from "path";
import { access, lstat, mkdir, open, realpath, stat } from "fs/promises";
import { constants } from "fs";
import { homedir } from "os";
import { AsyncLocalStorage } from "node:async_hooks";
import logger from "../helpers/logger.js";
import { isPrivateData } from "../helpers/privateData.js";

const O_NONBLOCK = constants.O_NONBLOCK ?? 0;

const DENIED_BASENAMES = new Set([
  ".npmrc", ".netrc", ".pgpass", ".htpasswd", ".dockercfg",
  ".git-credentials", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
]);
const DENIED_EXTENSIONS = new Set([".pem", ".key", ".pfx", ".p12", ".keystore"]);
const DENIED_FOLDER_FILES = new Set([".kube/config", ".docker/config.json"]);

export function secretPathPatterns() {
  return [
    "**/.env", "**/.env.*",
    ...[...DENIED_BASENAMES].map((name) => `**/${name}`),
    ...[...DENIED_EXTENSIONS].map((ext) => `**/*${ext}`),
    ...[...DENIED_FOLDER_FILES].map((file) => `**/${file}`),
  ];
}

export function isSecretFile(filePath) {
  const full = resolve(filePath).toLowerCase();
  const base = basename(full);
  if (base.startsWith(".env")) return true;
  if (DENIED_FOLDER_FILES.has(`${basename(dirname(full))}/${base}`)) return true;
  return DENIED_BASENAMES.has(base) || DENIED_EXTENSIONS.has(path.extname(base)) || isPrivateData(filePath);
}

export function expandTilde(p) {
  return p.replace(/^~(?=[\\/]|$)/, homedir());
}

export function isInside(real, root, pathImpl = path) {
  const rel = pathImpl.relative(root, real);
  if (rel === "") return true;
  if (pathImpl.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${pathImpl.sep}`);
}

async function realpathLoose(p) {
  try {
    return { real: await realpath(p), exists: true };
  } catch {
    const parent = dirname(p);
    if (parent === p) return { real: p, exists: false };
    const up = await realpathLoose(parent);
    return { real: join(up.real, basename(p)), exists: false };
  }
}

export async function realpathSafe(p) {
  return (await realpathLoose(p)).real;
}

const baseDir = () => process.cwd();
const scratchRoot = () => join(baseDir(), "var/scratch");
const skillsRoot = () => join(baseDir(), "skills");

function seedPaths() {
  const raw = [
    process.env.APERIO_ALLOWED_PATHS,
    process.env.APERIO_ALLOWED_PATHS_TO_READ,
    process.env.APERIO_ALLOWED_PATHS_TO_WRITE,
  ].filter(v => v && v.trim());
  const entries = (raw.length ? raw.join(",") : baseDir())
    .split(",")
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => resolve(expandTilde(p)));
  return removeRedundantChildren([...new Set(entries)]);
}

async function normalizeSingle(p) {
  return realpathSafe(resolve(expandTilde(p.trim())));
}

function withFloor(paths) {
  return [...new Set([...paths, baseDir(), scratchRoot()])];
}

function removeRedundantChildren(paths) {
  return paths.filter(p =>
    !paths.some(other => other !== p && p.startsWith(other + sep))
  );
}

let userPaths = null;
let settingsStore = null;

export function getAllowlist() {
  return withFloor(getUserPaths());
}

export function getUserPaths() {
  return userPaths ?? seedPaths();
}

export async function loadAllowlist(store) {
  settingsStore = store;
  const saved = await store.getSetting("allowed-paths");
  if (saved && Array.isArray(saved.paths)) {
    const normalized = await Promise.all(saved.paths.map(normalizeSingle));
    const cleaned = removeRedundantChildren(normalized);
    if (cleaned.length !== normalized.length) {
      await store.setSetting("allowed-paths", { paths: cleaned });
    }
    userPaths = cleaned;
  } else {
    const seed = removeRedundantChildren([...new Set(await Promise.all(seedPaths().map(realpathSafe)))]);
    userPaths = seed;
    await store.setSetting("allowed-paths", { paths: seed });
  }
  return getAllowlist();
}

function logAllowlistChange(before, after, source) {
  const added = after.filter((p) => !before.includes(p));
  const removed = before.filter((p) => !after.includes(p));
  if (!added.length && !removed.length) return;
  const parts = [];
  if (added.length) parts.push(`added ${added.join(", ")}`);
  if (removed.length) parts.push(`removed ${removed.join(", ")}`);
  logger.info(`[allowlist] ${source}: ${parts.join("; ")}`);
}

export async function setAllowlist(paths, source = "unknown") {
  const normalized = await Promise.all((paths || []).map(normalizeSingle));
  logAllowlistChange(getUserPaths(), normalized, source);
  userPaths = normalized;
  if (settingsStore) await settingsStore.setSetting("allowed-paths", { paths: normalized });
  return getAllowlist();
}

export const pathStorage = new AsyncLocalStorage();

export function runWithPaths(readPaths, writePaths, scratchDir, fn) {
  return pathStorage.run({ readPaths, writePaths, scratchDir }, fn);
}

export function getActivePaths() {
  const store = pathStorage.getStore();
  return {
    readPaths:  store?.readPaths  ?? getAllowlist(),
    writePaths: store?.writePaths ?? getAllowlist(),
  };
}

export function getWritablePaths() {
  const base = baseDir();
  const listed = getActivePaths().writePaths.filter(p => !isInside(p, base));
  return [getActiveScratchDir() ?? scratchRoot(), ...listed];
}

export function getActiveScratchDir() {
  return pathStorage.getStore()?.scratchDir ?? null;
}

export async function pathExists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export async function resolveScratchPath(p, { mustExist = false, redirectProjectRoot = false } = {}) {
  if (typeof p !== "string" || !p) return p;
  const scratch = getActiveScratchDir();
  const base = baseDir();
  if (p.startsWith("~") || isAbsolute(p)) {
    const abs = resolve(expandTilde(p));
    if (scratch && dirname(abs) === scratchRoot()) {
      const candidate = join(scratch, basename(abs));
      if (!mustExist || await pathExists(candidate)) return candidate;
    }
    if (redirectProjectRoot && scratch && !await pathExists(p)) {
      const parent = dirname(abs);
      if (parent === base || (dirname(parent) === base && !await pathExists(parent))) {
        return join(scratch, basename(abs));
      }
    }
    return p;
  }
  if (!scratch) return p;
  const candidate = join(scratch, p);
  if (mustExist && !await pathExists(candidate)) return p;
  return candidate;
}

function badPath(p) {
  if (typeof p !== "string" || p.trim() === "") return "Give a non-empty path.";
  if (p.includes("\0")) return "The path contains a null byte.";
  if (/^[\\/]{2}[?.][\\/]/.test(p)) return "Device paths (\\\\?\\, \\\\.\\) are not allowed.";
  return null;
}

const absolute = (p) => resolve(expandTilde(p));
const realRoots = (paths) => Promise.all(paths.map(realpathSafe));
const insideAny = (real, roots) => roots.some(root => isInside(real, root));
const readList = () => getActivePaths().readPaths;
const writeList = () => getActivePaths().writePaths;

async function writeRule() {
  const [roots, [base, scratch]] = await Promise.all([
    realRoots(writeList()),
    realRoots([baseDir(), scratchRoot()]),
  ]);
  return {
    roots,
    allows: (real) => insideAny(real, roots) && (!isInside(real, base) || isInside(real, scratch)),
  };
}

async function readRule() {
  const roots = await realRoots(readList());
  return { roots, allows: (real) => insideAny(real, roots) };
}

export async function isUnder(filePath, allowedPaths) {
  const [real, roots] = await Promise.all([realpathSafe(absolute(filePath)), realRoots(allowedPaths)]);
  return insideAny(real, roots);
}

export async function isReadPathAllowed(filePath) {
  if (badPath(filePath)) return false;
  return isUnder(filePath, readList());
}

export async function isWritePathAllowed(filePath) {
  if (badPath(filePath)) return false;
  const [real, rule] = await Promise.all([realpathSafe(absolute(filePath)), writeRule()]);
  return rule.allows(real);
}

export async function isScriptPathAllowed(filePath) {
  if (await isWritePathAllowed(filePath)) return true;
  if (!await isReadPathAllowed(filePath)) return false;
  const [real, skills] = await realRoots([absolute(filePath), skillsRoot()]);
  return isInside(real, skills);
}

function fail(code, input, message) {
  logger.warn(`[files] ${code}: ${JSON.stringify(String(input))}`);
  return { ok: false, code, message };
}

const notAllowed = (input, roots) =>
  fail("E_NOT_ALLOWED", input, `Not allowed: ${input}. Allowed folders: ${roots.join(", ")}`);
const secret = (input, p) =>
  fail("E_SECRET", input, `Secret or credential files are not allowed: ${basename(p)}`);
const notFound = (input) => fail("E_NOT_FOUND", input, `Not found: ${input}`);
const notFile = (input) => fail("E_NOT_FILE", input, `Not a regular file: ${input}`);
const alreadyExists = (input) => fail("E_EXISTS", input, `Already exists: ${input}`);
const swapped = (input) => fail("E_SWAPPED", input, `The path changed while it was opened: ${input}`);

function ioError(input, err) {
  if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return notFound(input);
  if (err?.code === "EISDIR" || err?.code === "ENXIO") return notFile(input);
  if (err?.code === "EEXIST") return alreadyExists(input);
  return fail("E_IO", input, `File error (${err?.code ?? err?.message}): ${input}`);
}

async function closeQuietly(fh) {
  if (!fh) return;
  try {
    await fh.close();
  } catch (err) {
    logger.warn(`[files] close failed: ${err.message}`);
  }
}

async function prepare(input, ruleFor) {
  const why = badPath(input);
  if (why) return { error: fail("E_BAD_PATH", input, why) };
  const rule = await ruleFor();
  if (!rule.roots.length) {
    return { error: fail("E_NO_ALLOWED_DIRS", input, "No folder is allowed. Add one in Settings → Allowed folders.") };
  }
  return { rule, abs: absolute(input) };
}

async function prove(p, held, rule) {
  let real;
  try {
    real = await realpath(p);
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  if (!rule.allows(real)) return null;
  const now = await stat(real, { bigint: true });
  return now.dev === held.dev && now.ino === held.ino ? real : null;
}

async function openProven(input, target, flags, rule, hooks) {
  await hooks.beforeOpen?.();
  const fh = await open(target, flags);
  try {
    await hooks.afterOpen?.(fh);
    const held = await fh.stat({ bigint: true });
    if (!held.isFile()) return { fh, error: notFile(input) };
    const real = await prove(target, held, rule);
    if (!real) return { fh, error: swapped(input) };
    if (isSecretFile(real)) return { fh, error: secret(input, real) };
    return { fh, held, real };
  } catch (err) {
    return { fh, error: ioError(input, err) };
  }
}

async function readHeld(fh, size, maxBytes) {
  const buf = Buffer.alloc(Math.min(size, maxBytes) + 1);
  let bytes = 0;
  for (;;) {
    const { bytesRead } = await fh.read(buf, bytes, buf.length - bytes, bytes);
    if (bytesRead === 0) break;
    bytes += bytesRead;
    if (bytes > maxBytes || bytes === buf.length) break;
  }
  return buf.subarray(0, bytes);
}

export async function gatedRead(input, { maxBytes = Number.MAX_SAFE_INTEGER, encoding = "utf8", hooks = {} } = {}) {
  const prep = await prepare(input, readRule);
  if (prep.error) return prep.error;
  const { rule, abs } = prep;
  let fh;
  try {
    const pre = await realpathLoose(abs);
    if (!rule.allows(pre.real)) return notAllowed(input, rule.roots);
    if (!pre.exists) return notFound(input);
    if (isSecretFile(abs) || isSecretFile(pre.real)) return secret(input, pre.real);

    const opened = await openProven(input, abs, constants.O_RDONLY | O_NONBLOCK, rule, hooks);
    fh = opened.fh;
    if (opened.error) return opened.error;
    const size = Number(opened.held.size);
    if (size > maxBytes) return fail("E_TOO_LARGE", input, `File too large (${size} bytes). Max ${maxBytes}.`);
    const buf = await readHeld(fh, size, maxBytes);
    if (buf.length > maxBytes) return fail("E_TOO_LARGE", input, `File too large (over ${maxBytes} bytes).`);
    const body = encoding ? { text: buf.toString(encoding) } : { buffer: buf };
    return { ok: true, ...body, realPath: opened.real, bytes: buf.length };
  } catch (err) {
    return ioError(input, err);
  } finally {
    await closeQuietly(fh);
  }
}

const isTaken = (path) => lstat(path).then(() => true, () => false);

async function createTarget(input, abs, rule, createDirs) {
  const parentPath = dirname(abs);
  let parent = await realpathLoose(parentPath);
  if (!rule.allows(parent.real)) return { error: notAllowed(input, rule.roots) };
  if (!parent.exists) {
    if (!createDirs) return { error: fail("E_NOT_FOUND", input, `Folder not found: ${parentPath}`) };
    await mkdir(parent.real, { recursive: true });
    parent = await realpathLoose(parentPath);
    if (!parent.exists || !rule.allows(parent.real)) return { error: notAllowed(input, rule.roots) };
  }
  const target = join(parent.real, basename(abs));
  return await isTaken(target) ? { error: alreadyExists(input) } : { target };
}

async function existingTarget(input, abs, rule) {
  const pre = await realpathLoose(abs);
  if (!rule.allows(pre.real)) return { error: notAllowed(input, rule.roots) };
  if (!pre.exists) return { error: notFound(input) };
  if (isSecretFile(pre.real)) return { error: secret(input, pre.real) };
  return { target: abs };
}

const WRITE_FLAGS = {
  create:    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
  overwrite: constants.O_WRONLY | O_NONBLOCK,
  append:    constants.O_WRONLY | constants.O_APPEND | O_NONBLOCK,
};

export async function gatedWrite(input, data, { mode, createDirs = false, hooks = {} } = {}) {
  const prep = await prepare(input, writeRule);
  if (prep.error) return prep.error;
  const { rule, abs } = prep;
  if (!WRITE_FLAGS[mode]) return fail("E_BAD_ARGS", input, 'mode must be "create", "overwrite" or "append".');
  if (typeof data !== "string" && !Buffer.isBuffer(data)) return fail("E_BAD_ARGS", input, "Content must be text.");
  if (isSecretFile(abs)) return secret(input, abs);
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");

  let fh;
  try {
    const picked = mode === "create"
      ? await createTarget(input, abs, rule, createDirs)
      : await existingTarget(input, abs, rule);
    if (picked.error) return picked.error;

    const opened = await openProven(input, picked.target, WRITE_FLAGS[mode], rule, hooks);
    fh = opened.fh;
    if (opened.error) return opened.error;

    const sizeBefore = Number(opened.held.size);
    if (mode === "overwrite") await fh.truncate(0);
    let written = 0;
    while (written < bytes.length) {
      const position = mode === "append" ? null : written;
      const { bytesWritten } = await fh.write(bytes, written, bytes.length - written, position);
      written += bytesWritten;
    }
    return { ok: true, realPath: opened.real, bytes: bytes.length, created: mode === "create", sizeBefore };
  } catch (err) {
    return ioError(input, err);
  } finally {
    await closeQuietly(fh);
  }
}
