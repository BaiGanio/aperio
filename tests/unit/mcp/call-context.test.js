import "#require-box";
import { afterEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { callDeadline, callSignal, trackCalls } from "../../../mcp/call-context.js";
import { collectOutput } from "../../../mcp/tools/shell.js";

const settle = () => new Promise(resolve => setImmediate(resolve));

function fakeChild(pid) {
  return Object.assign(new EventEmitter(), { pid, stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
}

async function callAndStop(handler) {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  trackCalls(server);
  let started;
  const running = new Promise(resolve => { started = resolve; });
  server.registerTool("slow", { description: "slow" }, () => { started(); return handler(); });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const controller = new AbortController();
  const call = client.callTool({ name: "slow" }, undefined, { signal: controller.signal });
  call.catch(() => {});
  await running;
  controller.abort();
  await assert.rejects(call);
  await settle();
  await client.close();
}

describe("a stopped tool call (F-R4-A17-2)", { timeout: 5000 }, () => {
  afterEach(() => { mock.restoreAll(); });

  test("the stop reaches the running tool", async () => {
    let signal;
    let deadline;
    await callAndStop(async () => {
      signal = callSignal();
      deadline = callDeadline(60_000);
      await settle();
      assert.equal(callSignal(), signal);
      await new Promise(resolve => signal.addEventListener("abort", resolve));
      return { content: [] };
    });
    assert.equal(signal.aborted, true);
    assert.equal(deadline.aborted, true);
    assert.equal(callSignal(), undefined);
  });

  test("a running script is stopped with its process group", { skip: process.platform === "win32" }, async () => {
    const signals = [];
    const child = fakeChild(4300);
    mock.method(process, "kill", (pid, signal) => {
      signals.push([pid, signal]);
      if (signal === "SIGTERM") child.emit("close", null);
      return true;
    });
    let result;
    await callAndStop(async () => {
      result = await collectOutput(child, "test", 60_000);
      return { content: [] };
    });
    assert.deepEqual(signals[0], [-4300, "SIGTERM"]);
    assert.equal(result.timedOut, false);
  });
});
