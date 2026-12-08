import { basename, join } from "path";
import fs from "fs/promises";
import { getActivePaths, getWritablePaths } from "../../../lib/routes/paths.js";

export const ALLOWED_EXTENSIONS = new Set([
  ".js", ".ts", ".jsx", ".tsx", ".py", ".go", ".rs", ".java",
  ".json", ".yaml", ".yml", ".toml", ".md", ".txt", ".html",
  ".css", ".sql", ".sh",
]);

export const READ_FILE_CHUNK_SIZE = 500;
export const READ_FILE_MAX_OFFSET = 10_000;
export const READ_FILE_MAX_BYTES = 500_000;

export const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", "coverage", "__pycache__", ".venv", "venv"]);
export const KEY_FILES = new Set(["package.json", "README.md", "readme.md", "pyproject.toml", "Cargo.toml", "go.mod", "docker-compose.yml"]);
export const CODE_EXTS = new Set([".js", ".ts", ".py", ".go", ".rs", ".java", ".jsx", ".tsx"]);

function suggestReadPath(filePath, primary) {
  const projectRe = new RegExp(`^.*?/${basename(primary)}(?=/|$)`);
  const tail = filePath.replace(projectRe, "").replace(/^\/project\b/, "");
  return tail ? `${primary}${tail}` : primary;
}

export function formatPathError(action, filePath) {
  const paths     = action === "Read" ? getActivePaths().readPaths : getWritablePaths();
  const primary   = paths[0] ?? process.cwd();
  const list      = paths.map(p => `  - ${p}`).join("\n");
  const suggested = action === "Read"
    ? suggestReadPath(String(filePath ?? ""), primary)
    : join(primary, basename(String(filePath ?? "")));
  return { content: [{ type: "text", text:
    `❌ ${action} not allowed: ${filePath}\n\n` +
    `CORRECT PATH TO USE: ${suggested}\n\n` +
    `Retry the tool call immediately with the corrected path above. Do NOT ask the user — ` +
    `you already have the information needed to proceed.\n\n` +
    `Allowed ${action.toLowerCase()} paths:\n${list}`
  }] };
}

export function gateErrorOut(action, filePath, result) {
  if (result.code === "E_NOT_ALLOWED") return formatPathError(action, filePath);
  if (result.code === "E_NOT_FOUND") return textOut(`❌ File not found: ${filePath}`);
  return textOut(`❌ ${result.message}`);
}

export async function statOrNull(p, { followLinks = true } = {}) {
  try {
    return await (followLinks ? fs.stat(p) : fs.lstat(p));
  } catch {
    return null;
  }
}

export function textOut(text) {
  return { content: [{ type: "text", text }] };
}
