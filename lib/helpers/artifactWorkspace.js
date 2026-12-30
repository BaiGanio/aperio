import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { getActiveScratchDir } from "../routes/paths.js";
import { varDir } from "./runtimeRoot.js";
import { sessionRetentionMs } from "./sessionRetention.js";

let standaloneRunDir = null;
let sweepPromise = null;

async function pruneExpiredRunWorkspaces(scratchRoot, now = Date.now()) {
  let entries = [];
  try { entries = await readdir(scratchRoot, { withFileTypes: true }); }
  catch { return; }

  await Promise.all(entries
    .filter(entry => entry.isDirectory() && entry.name.startsWith("mcp-"))
    .map(async entry => {
      const path = join(scratchRoot, entry.name);
      try {
        const info = await stat(path);
        if (now - info.mtimeMs > sessionRetentionMs()) await rm(path, { recursive: true, force: true });
      } catch { /* another process may have removed it */ }
    }));
}

export async function getArtifactWorkspace() {
  const active = getActiveScratchDir();
  if (active) {
    return { dir: active, urlBase: `/scratch/${basename(active)}`, ownership: "session" };
  }

  const scratchRoot = varDir("scratch");
  if (!standaloneRunDir) standaloneRunDir = join(scratchRoot, `mcp-${randomUUID()}`);
  await mkdir(standaloneRunDir, { recursive: true });
  sweepPromise ??= pruneExpiredRunWorkspaces(scratchRoot);
  await sweepPromise;
  return {
    dir: standaloneRunDir,
    urlBase: `/scratch/${basename(standaloneRunDir)}`,
    ownership: "run",
  };
}

export { pruneExpiredRunWorkspaces };
