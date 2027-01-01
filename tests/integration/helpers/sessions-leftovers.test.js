import "#require-box";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createArtifactStore } from "../../../lib/context/artifactStore.js";
import * as sessions from "../../../lib/helpers/sessions.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const savedEnv = { ...process.env };
let root;
let store;

beforeEach(() => {
  process.env.APERIO_NO_LLAMA_LOG = "on";
  process.env.SESSION_RETENTION_DAYS = "90";
  root = mkdtempSync(join(tmpdir(), "aperio-leftovers-"));
  sessions.init(root);
  store = createArtifactStore({ rootDir: join(root, "var/agent-artifacts") });
});

afterEach(() => {
  process.env = { ...savedEnv };
  rmSync(root, { recursive: true, force: true });
});

const startChat = () => sessions.createSession({ model: "m", provider: "p" });
const chatFile = (id) => join(root, "var/sessions", `${id}.json`);
const scratchDir = (id) => join(root, "var/scratch", id);
const resultDir = (id) => join(root, "var/agent-artifacts/sessions", id);

function put(path, text = "x") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function leaveFiles(id) {
  store.put({ scope: "session", ownerId: id, sourceTool: "run_shell", content: "late result" });
  put(join(scratchDir(id), "report.csv"));
}

function age(id, days) {
  const at = new Date(Date.now() - days * DAY_MS);
  for (const dir of [scratchDir(id), resultDir(id)]) utimesSync(dir, at, at);
}

const leftovers = (id) => [scratchDir(id), resultDir(id)].filter(existsSync);

describe("a chat that is deleted while it is open (F-R4-A08-3)", () => {
  test("leaves no files after it closes", () => {
    const id = startChat();
    assert.equal(sessions.deleteSession(id), true);
    leaveFiles(id);
    const upload = put(join(root, "var/uploads/late.txt"));
    const log = put(join(root, "var/logs", `${id}.log`));
    const message = { role: "user", content: "late" };

    sessions.finaliseSession(id, [message], new WeakMap([[message, [{ savedPath: upload }]]]), true);

    assert.deepEqual(leftovers(id), []);
    assert.equal(existsSync(upload), false);
    assert.equal(existsSync(log), false);
  });

  test("a chat file that exists but cannot be read keeps its files", () => {
    const id = startChat();
    leaveFiles(id);
    writeFileSync(chatFile(id), "APERIO-ENC1:unreadable");

    sessions.finaliseSession(id, [{ role: "user", content: "hi" }]);

    assert.equal(leftovers(id).length, 2);
  });

  test("an unsafe id removes nothing", () => {
    const kept = put(join(root, "var/scratch/kept/file.txt"));
    for (const id of [null, undefined, "", "..", "../scratch"]) sessions.finaliseSession(id, []);
    assert.equal(existsSync(kept), true);
  });
});

describe("files of a deleted chat after a crash (F-R4-A08-3)", () => {
  test("the pruner removes old folders that have no chat file", () => {
    const id = randomUUID();
    leaveFiles(id);
    age(id, 91);
    sessions.pruneOldSessions();
    assert.deepEqual(leftovers(id), []);
  });

  test("the pruner keeps new folders, folders of a chat and folders of others", () => {
    const fresh = randomUUID();
    const unreadable = startChat();
    writeFileSync(chatFile(unreadable), "APERIO-ENC1:unreadable");
    const other = `mcp-${randomUUID()}`;
    for (const id of [fresh, unreadable, other]) leaveFiles(id);
    for (const id of [unreadable, other]) age(id, 400);

    sessions.pruneOldSessions();

    for (const id of [fresh, unreadable, other]) assert.equal(leftovers(id).length, 2, id);
  });
});
