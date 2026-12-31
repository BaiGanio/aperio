import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import { configDefault, configText } from "../config.js";
import logger from "../helpers/logger.js";
import { isInside } from "../routes/paths.js";

const SETTING = "APERIO_IDENTITY_FILE";

const shippedDir = (root) => resolve(root, "id");
const overlayDir = (root) => resolve(root, "var", "id");

function isIdentityName(name) {
  return extname(name) === ".md" && !isAbsolute(name) && !name.split(/[\\/]/).includes("..");
}

function readInside(dir, name) {
  try {
    const real = realpathSync(resolve(dir, name));
    return isInside(real, realpathSync(dir)) ? readFileSync(real, "utf-8") : null;
  } catch {
    return null;
  }
}

function readIdentity(root, name) {
  if (!isIdentityName(name)) return null;
  return readInside(overlayDir(root), name) ?? readInside(shippedDir(root), name);
}

export function loadIdentity(root) {
  const name = configText(SETTING);
  const content = readIdentity(root, name);
  if (content !== null) return { name, content };
  const fallback = configDefault(SETTING);
  if (name !== fallback) logger.warn(`[agent] ${SETTING}="${name}" is not a readable .md file inside id/ or var/id/ — using ${fallback}`);
  return { name: fallback, content: readIdentity(root, fallback) ?? "" };
}

export function saveIdentity(root, name, content) {
  const dir = overlayDir(root);
  const target = resolve(dir, name);
  mkdirSync(dirname(target), { recursive: true });
  const leaves = !isIdentityName(name)
    || !isInside(realpathSync(dirname(target)), realpathSync(dir))
    || (lstatSync(target, { throwIfNoEntry: false }) && readInside(dir, name) === null);
  if (leaves) throw new Error(`${name} points outside var/id/`);
  writeFileSync(target, content, "utf-8");
}
