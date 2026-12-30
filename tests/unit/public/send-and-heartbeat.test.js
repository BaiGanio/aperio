import "#require-box";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

const source = (name) => readFileSync(new URL(`../../../public/scripts/${name}`, import.meta.url), "utf8");
const cut = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to));
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the heartbeat starts later when the first settings request fails", async () => {
  const calls = [];
  const retries = [];
  let failing = true;
  const ctx = createContext({
    document: { addEventListener() {}, hidden: false },
    setInterval: (_, ms) => calls.push(`every ${ms}`),
    setTimeout: (retry) => retries.push(retry),
    fetch: async (url) => {
      calls.push(url);
      if (failing) throw new Error("offline");
      return { json: async () => ({ heartbeatIntervalSeconds: 60 }) };
    },
  });
  runInContext(cut(source("api.js"), "(async function startHeartbeat", "function initPopoverMenu"), ctx);
  await settle();
  assert.deepEqual(calls, ["/api/config/client"]);
  assert.equal(retries.length, 1);
  failing = false;
  await retries[0]();
  assert.deepEqual(calls.slice(1), ["/api/config/client", "every 60000", "/api/heartbeat"]);
});

function attachmentReader(fileToBase64) {
  const shown = [];
  const ctx = createContext({
    fileToBase64,
    window: { showErrorModal: (message) => shown.push(message) },
    t: (key, params) => `${key}:${params.name}`,
  });
  runInContext(cut(source("chat.js"), "async function readAttachments", "function fileToBase64"), ctx);
  return { read: ctx.readAttachments, shown };
}

test("a file that cannot be read stops the message and says which file", async () => {
  const { read, shown } = attachmentReader(async () => { throw new Error("gone"); });
  assert.equal(await read([{ name: "a.pdf", type: "application/pdf" }]), null);
  assert.deepEqual(shown, ["chat_file_unreadable:a.pdf"]);
});

test("readable files are attached in order", async () => {
  const { read, shown } = attachmentReader(async (file) => `data of ${file.name}`);
  const files = await read([{ name: "a", type: "x" }, { name: "b", type: "y" }]);
  assert.deepEqual([...files].map((file) => file.data), ["data of a", "data of b"]);
  assert.deepEqual(shown, []);
});
