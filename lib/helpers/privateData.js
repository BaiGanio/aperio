import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { APP_ROOT, sqlitePath } from "../../db/sqlite/path.js";
import { runtimeRoot } from "./runtimeRoot.js";

export const DATA_DIR = ".sqlite";
const STATE_DIR = "var";
const OPEN_STATE_FOLDERS = new Set(["scratch", "uploads", "skills", "venv", "home"]);
const OPEN_COPY_NAMES = ["aperio-db-", "aperio-legacy-recovery-"];
const DATABASE_SUFFIX = /^(-(wal|shm|journal)|\.(encrypted\.bak|decrypted\.tmp|bak|tmp))?$/;

function realPathOf(path) {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPathOf(parent), basename(path));
  }
}

const unique = (list) => [...new Set(list)];
const bothNames = (path) => unique([path, realPathOf(path)]);

export const ownRoots = () => unique([process.cwd(), APP_ROOT, runtimeRoot(APP_ROOT)].map(realPathOf));

function databaseFile() {
  const path = sqlitePath();
  return path === ":memory:" ? null : path;
}

export function privateFilePrefixes() {
  const database = databaseFile();
  return [...(database ? [realPathOf(database)] : []), ...OPEN_COPY_NAMES.map((name) => join(realPathOf(tmpdir()), name))];
}

function isDatabase(path) {
  const database = databaseFile()?.toLowerCase();
  if (!database || !basename(path).startsWith(basename(database))) return false;
  return bothNames(databaseFile()).map((name) => name.toLowerCase())
    .some((name) => path.startsWith(name) && DATABASE_SUFFIX.test(path.slice(name.length)));
}

function isOpenCopy(path) {
  return OPEN_COPY_NAMES.some((name) => basename(path).startsWith(name))
    && bothNames(tmpdir()).some((dir) => dir.toLowerCase() === dirname(path));
}

let rootNames = { key: null, names: [] };

function ownRootNames() {
  const roots = [process.cwd(), APP_ROOT, runtimeRoot(APP_ROOT)];
  const key = roots.join("\n");
  if (rootNames.key !== key) rootNames = { key, names: unique(roots.flatMap(bothNames)).map((root) => root.toLowerCase()) };
  return rootNames.names;
}

function isInDataDir(path) {
  return ownRootNames().filter((root) => path.startsWith(`${root}${sep}`)).some((root) => {
    const [folder, entry] = path.slice(root.length + 1).split(sep);
    return entry !== undefined && (folder === DATA_DIR || (folder === STATE_DIR && !OPEN_STATE_FOLDERS.has(entry)));
  });
}

export function isPrivateData(filePath) {
  const path = resolve(filePath).toLowerCase();
  return isDatabase(path) || isOpenCopy(path) || isInDataDir(path);
}
