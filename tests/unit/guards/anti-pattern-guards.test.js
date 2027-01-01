import "#require-box";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
const FIXTURES = path.join(import.meta.dirname, "fixtures");

const AP4_REQUEST_PATH = ["lib/routes/paths.js", "mcp/tools/files"];
const AP4_EXCEPTIONS = [
];
const AP6_SCOPE = ["db", "mcp/tools/files", "lib/routes/paths.js"];
const GATE_MODULE = "lib/routes/paths.js";
const GATE_CALLERS = ["lib", "mcp", "db", "scripts", "server.js"];
const AWAITED = /(?:\bawait|\breturn|\bfunction|Promise\.all\(\[.*)\s*$/;

const CACHE_DECL = /^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*new\s+(?:Map|Set|WeakMap|WeakSet)\s*\(/gm;
const SYNC_CALL = /\b(\w+Sync)\s*\(/g;

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

async function jsFiles(root, entries) {
  const out = [];
  async function walk(rel) {
    const abs = path.join(root, rel);
    const info = await stat(abs).catch(() => null);
    if (!info) return;
    if (info.isFile()) { if (rel.endsWith(".js")) out.push(rel); return; }
    for (const name of await readdir(abs)) {
      if (name === "node_modules") continue;
      await walk(path.posix.join(rel, name));
    }
  }
  for (const entry of entries) await walk(entry);
  return out;
}

function lineOf(src, index) {
  return src.slice(0, index).split("\n").length;
}

async function scanAp4(root) {
  const found = [];
  for (const rel of await jsFiles(root, AP4_REQUEST_PATH)) {
    const src = stripComments(await readFile(path.join(root, rel), "utf8"));
    for (const m of src.matchAll(SYNC_CALL)) {
      const allowed = AP4_EXCEPTIONS.some((e) => e.file === rel && e.call === m[1]);
      if (!allowed) found.push(`AP4: ${rel}:${lineOf(src, m.index)} ${m[1]}() blocks the event loop`);
    }
  }
  return found;
}

async function scanAp6(root) {
  const found = [];
  for (const rel of await jsFiles(root, AP6_SCOPE)) {
    const src = stripComments(await readFile(path.join(root, rel), "utf8"));
    for (const m of src.matchAll(CACHE_DECL)) {
      const mutated = new RegExp(`\\b${m[1]}\\.(?:set|add|push|unshift)\\s*\\(`).test(src);
      if (mutated) found.push(`AP6: ${rel}:${lineOf(src, m.index)} module-level cache "${m[1]}" has no size limit`);
    }
  }
  return found;
}

async function gateFunctions() {
  const src = await readFile(path.join(REPO, GATE_MODULE), "utf8");
  return [...src.matchAll(/^export\s+async\s+function\s+(\w+)/gm)].map((m) => m[1]);
}

async function scanGateAwait(root) {
  const names = await gateFunctions();
  const call = new RegExp(`(?<![\\w.$])(${names.join("|")})\\s*\\(`, "g");
  const found = [];
  for (const rel of await jsFiles(root, GATE_CALLERS)) {
    const src = stripComments(await readFile(path.join(root, rel), "utf8"));
    for (const m of src.matchAll(call)) {
      const lineStart = src.lastIndexOf("\n", m.index) + 1;
      if (AWAITED.test(src.slice(lineStart, m.index))) continue;
      found.push(`gate: ${rel}:${lineOf(src, m.index)} ${m[1]}() is not awaited`);
    }
  }
  return found;
}

async function project(t, plants) {
  const root = await mkdtemp(path.join(tmpdir(), "aperio-guard-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [fixture, target] of plants) {
    await mkdir(path.dirname(path.join(root, target)), { recursive: true });
    await cp(path.join(FIXTURES, fixture), path.join(root, target));
  }
  return root;
}

test("AP4: a sync fs call planted in a file tool fails and names AP4", async (t) => {
  const root = await project(t, [["ap4/bad-sync-fs.js", "mcp/tools/files/prompt-loader.js"]]);
  const found = await scanAp4(root);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.match(found[0], /^AP4: mcp\/tools\/files\/prompt-loader\.js:\d+ readFileSync/);
});

test("AP4: a sync fs call planted in the path module fails", async (t) => {
  const root = await project(t, [["ap4/gate-realpath.js", "lib/routes/paths.js"]]);
  assert.deepEqual(
    (await scanAp4(root)).map((f) => f.replace(/:\d+ /, " ")),
    [
      "AP4: lib/routes/paths.js realpathSync() blocks the event loop",
      "AP4: lib/routes/paths.js existsSync() blocks the event loop",
    ],
  );
});

test("green - AP4: sync fs is allowed in boot code off the request path", async (t) => {
  const root = await project(t, [["ap4/good-sync-in-boot.js", "scripts/prompt-loader-boot.js"]]);
  assert.deepEqual(await scanAp4(root), []);
});

test("green - AP4: a sync call in a comment is not a call", async (t) => {
  const root = await project(t, [["ap6/good-frozen-table.js", "mcp/tools/files/table.js"]]);
  await mkdir(path.join(root, "mcp/tools/files"), { recursive: true });
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path.join(root, "mcp/tools/files/note.js"), "// readFileSync(p)\n/* statSync(p) */\nexport const url = 'https://x.test//existsSync(';\n");
  assert.deepEqual(await scanAp4(root), []);
});

test("gate: an async gate call with no await fails", async (t) => {
  const root = await project(t, [["gate/bad-unawaited.js", "mcp/tools/save.js"]]);
  assert.deepEqual(
    (await scanGateAwait(root)).map((f) => f.replace(/:\d+ /, " ")),
    ["gate: mcp/tools/save.js isWritePathAllowed() is not awaited"],
  );
});

test("green - every async gate call in the repository is awaited", async () => {
  assert.deepEqual(await scanGateAwait(REPO), []);
});

test("AP6: a mutated module-level cache planted in the store fails and names AP6", async (t) => {
  const root = await project(t, [["ap6/bad-unbounded-cache.js", "db/sqlite/memo-cache.js"]]);
  const found = await scanAp6(root);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.match(found[0], /^AP6: db\/sqlite\/memo-cache\.js:1 module-level cache "cache"/);
});

test("green - AP6: a frozen lookup table is not a cache", async (t) => {
  const root = await project(t, [["ap6/good-frozen-table.js", "db/sqlite/tool-name-table.js"]]);
  assert.deepEqual(await scanAp6(root), []);
});

test("green - the repository passes AP4 on the request path", async () => {
  assert.deepEqual(await scanAp4(REPO), []);
});

test("green - the repository passes AP6 in the store and file tools", async () => {
  assert.deepEqual(await scanAp6(REPO), []);
});

test("AP4: every exception still names a sync call that exists", async () => {
  for (const { file, call, reason } of AP4_EXCEPTIONS) {
    const src = stripComments(await readFile(path.join(REPO, file), "utf8"));
    assert.ok(new RegExp(`\\b${call}\\s*\\(`).test(src), `stale AP4 exception: ${file} ${call} (${reason})`);
  }
});

let store;
let oldPath;
let oldDims;

before(async () => {
  oldPath = process.env.SQLITE_PATH;
  oldDims = process.env.EMBEDDING_DIMS;
  process.env.SQLITE_PATH = ":memory:";
  process.env.EMBEDDING_DIMS = "4";
  const { SqliteStore } = await import("../../../db/sqlite.js");
  store = await SqliteStore.init();
});

after(() => {
  store?.close();
  if (oldPath === undefined) delete process.env.SQLITE_PATH; else process.env.SQLITE_PATH = oldPath;
  if (oldDims === undefined) delete process.env.EMBEDDING_DIMS; else process.env.EMBEDDING_DIMS = oldDims;
});

function sizeOf(value) {
  if (Array.isArray(value)) return value.length;
  if (value instanceof Map || value instanceof Set) return value.size;
  return 0;
}

test("AP6: the SQLite store keeps no copy of the memory table in RAM", async () => {
  const before = Number(store.db.prepare("SELECT COUNT(*) AS n FROM memories").get().n);
  const rows = 50;
  for (let i = 0; i < rows; i++) {
    await store.insert({ type: "fact", title: `ap6 row ${i}`, content: "c", tags: [] });
  }
  const grown = Object.entries(store)
    .filter(([, value]) => sizeOf(value) >= before + rows)
    .map(([key, value]) => `${key} (${sizeOf(value)})`);
  assert.deepEqual(grown, [], "a store field grows with the memory table");
  assert.equal(typeof store.refreshCache, "undefined", "refreshCache() reloads the whole table after each write");
});
