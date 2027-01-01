import "#require-box";
import { once } from "node:events";
import { after, afterEach, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const childProcess = createRequire(import.meta.url)("node:child_process");
const root = mkdtempSync(join(tmpdir(), "aperio-bootstrap-encrypted-"));
const dbPath = join(root, "aperio.db");
const saved = { path: process.env.SQLITE_PATH, encrypt: process.env.APERIO_DB_ENCRYPT };

let SqliteStore;

const fileIsPlain = () => readFileSync(dbPath).toString("utf8", 0, 15) === "SQLite format 3";

before(async () => {
  const fakeKeyStore = () => "ab".repeat(32);
  mock.method(childProcess, "execSync", fakeKeyStore);
  mock.method(childProcess, "execFileSync", fakeKeyStore);
  process.env.SQLITE_PATH = dbPath;
  process.env.APERIO_DB_ENCRYPT = "1";
  ({ SqliteStore } = await import("../../../db/sqlite.js"));
});

after(() => {
  mock.restoreAll();
  for (const [key, value] of [["SQLITE_PATH", saved.path], ["APERIO_DB_ENCRYPT", saved.encrypt]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const macOnly = { skip: process.platform !== "darwin" ? "the fake key store answers only like the macOS one" : false };
const workerFile = fileURLToPath(new URL("./fixtures/encrypted-store-worker.mjs", import.meta.url));

const workers = new Set();
afterEach(() => {
  for (const child of workers) child.kill("SIGKILL");
  workers.clear();
});

async function startWorker(file) {
  const child = childProcess.fork(workerFile, { env: { ...process.env, SQLITE_PATH: file, APERIO_DB_ENCRYPT: "1" }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  workers.add(child);
  const answer = async () => {
    const [message] = await Promise.race([
      once(child, "message"),
      once(child, "exit").then(([code]) => { throw new Error(`worker ended with ${code}`); }),
    ]);
    if (message.error) throw new Error(message.error);
    return message.value;
  };
  await answer();
  return {
    ask: (action, key) => { child.send({ action, key }); return answer(); },
    kill: async () => { const gone = once(child, "exit"); child.kill("SIGKILL"); await gone; },
  };
}

async function readAfterRestart(file, keys) {
  const reader = await startWorker(file);
  const found = [];
  for (const key of keys) if ((await reader.ask("read", key))?.kept) found.push(key);
  await reader.ask("close");
  return found;
}

test("two processes share one encrypted database, and every write survives a restart", macOnly, async () => {
  const file = join(root, "shared.db");
  await (await startWorker(file)).ask("close");

  const server = await startWorker(file);
  const helper = await startWorker(file);
  await server.ask("write", "from-server");
  await helper.ask("write", "from-helper");
  assert.deepEqual(await server.ask("read", "from-helper"), { kept: true });

  await server.ask("close");
  await helper.ask("write", "after-server-closed");
  await helper.ask("close");

  const keys = ["from-server", "from-helper", "after-server-closed"];
  assert.deepEqual(await readAfterRestart(file, keys), keys);
});

test("a killed helper does not stop the server from saving and cleaning up", macOnly, async () => {
  const file = join(root, "killed-helper.db");
  const server = await startWorker(file);
  const helper = await startWorker(file);
  await helper.ask("write", "from-helper");
  await helper.kill();
  await server.ask("write", "from-server");
  await server.ask("close");

  const { workingCopyPath } = await import("../../../db/encrypt.js");
  assert.equal(existsSync(workingCopyPath(file)), false);
  assert.deepEqual(await readAfterRestart(file, ["from-helper", "from-server"]), ["from-helper", "from-server"]);
});

test("a close that leaves another process open still saves the data on disk", macOnly, async () => {
  const file = join(root, "early-close.db");
  const server = await startWorker(file);
  const helper = await startWorker(file);
  await server.ask("write", "from-server");
  await server.ask("close");
  await helper.kill();

  const { workingCopyPath } = await import("../../../db/encrypt.js");
  rmSync(workingCopyPath(file), { force: true });
  assert.deepEqual(await readAfterRestart(file, ["from-server"]), ["from-server"]);
});

test("an encrypted database keeps its data, and turning encryption off makes it plain", macOnly, async () => {
  const first = await SqliteStore.init();
  await first.setSetting("probe", { kept: true });
  await first.close();
  assert.equal(fileIsPlain(), false);

  const second = await SqliteStore.init();
  assert.deepEqual(await second.getSetting("probe"), { kept: true });
  await second.close();

  process.env.APERIO_DB_ENCRYPT = "0";
  const third = await SqliteStore.init();
  assert.deepEqual(await third.getSetting("probe"), { kept: true });
  await third.close();
  assert.equal(fileIsPlain(), true);
});
