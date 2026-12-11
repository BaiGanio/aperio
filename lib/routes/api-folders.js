import { constants } from "node:fs";
import { access, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, parse } from "node:path";
import { expandTilde, getAllowlist, isInside } from "./paths.js";
import { logError } from "../helpers/logger.js";

const MAX_FOLDERS = 500;
const STATUS_BY_CODE = {
  ENOENT: 404, ENOTDIR: 404, EACCES: 403, EPERM: 403, ERR_INVALID_ARG_VALUE: 400,
};

function startFolders() {
  const projectRoot = process.cwd();
  const outside = getAllowlist().filter((path) => !isInside(path, projectRoot));
  return [...outside, parse(projectRoot).root];
}

function crumbsTo(path) {
  const parent = dirname(path);
  const here = { name: basename(path) || path, path };
  return parent === path ? [here] : [...crumbsTo(parent), here];
}

async function describeFolder(path, name) {
  try {
    if (!(await stat(path)).isDirectory()) return null;
  } catch {
    return null;
  }
  const canOpen = await access(path, constants.R_OK | constants.X_OK).then(() => true, () => false);
  return { name, path, canOpen };
}

async function listFolder(input) {
  const path = await realpath(input);
  const entries = await readdir(path, { withFileTypes: true });
  const names = entries
    .filter((entry) => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink()))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const shown = names.slice(0, MAX_FOLDERS);
  const folders = await Promise.all(shown.map((name) => describeFolder(join(path, name), name)));
  return {
    path,
    crumbs: crumbsTo(path),
    folders: folders.filter(Boolean),
    limitedTo: names.length > MAX_FOLDERS ? MAX_FOLDERS : null,
  };
}

async function listFirst(paths) {
  let failure;
  for (const path of paths) {
    try {
      return await listFolder(path);
    } catch (err) {
      failure = err;
    }
  }
  throw failure;
}

export function mountFolderRoutes(router) {
  router.get("/folders", async (req, res) => {
    const { path } = req.query;
    if (path !== undefined && (typeof path !== "string" || !path.trim())) {
      return res.status(400).json({ error: "path must be a non-empty string" });
    }
    try {
      res.json(await listFirst(path === undefined ? startFolders() : [expandTilde(path)]));
    } catch (err) {
      const status = STATUS_BY_CODE[err.code] ?? 500;
      if (status === 500) logError("GET /api/folders failed", err);
      res.status(status).json({ error: err.message });
    }
  });
}
