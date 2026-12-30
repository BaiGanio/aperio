import "#require-box";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { collectOutput } from "../../../mcp/tools/shell.js";
import { groupOptions } from "../../../mcp/tools/shell/childGroup.js";

const posixOnly = { skip: process.platform === "win32" };

function fakeChild(pid) {
  return Object.assign(new EventEmitter(), { pid, stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
}

describe("a run ends at its time limit", posixOnly, () => {
  let signals;
  let onSignal;
  beforeEach((t) => {
    signals = [];
    onSignal = () => {};
    t.mock.method(process, "kill", (pid, signal) => { signals.push([pid, signal]); onSignal(signal); return true; });
    t.mock.timers.enable({ apis: ["setTimeout"] });
  });
  afterEach((t) => t.mock.timers.reset());

  test("a child that ignores SIGTERM gets SIGKILL for its whole group", async (t) => {
    const child = fakeChild(4242);
    onSignal = (signal) => { if (signal === "SIGKILL") child.emit("close", null); };
    const run = collectOutput(child, "test", 200);
    t.mock.timers.tick(200);
    assert.deepEqual(signals, [[-4242, "SIGTERM"]]);
    t.mock.timers.tick(2_000);
    assert.equal((await run).timedOut, true);
    assert.deepEqual(signals[1], [-4242, "SIGKILL"]);
  });

  test("the run ends also when the child never closes", async (t) => {
    const child = fakeChild(4243);
    const run = collectOutput(child, "test", 200);
    child.stdout.write("partial");
    for (const ms of [200, 2_000, 1_000]) t.mock.timers.tick(ms);
    const result = await run;
    assert.equal(result.timedOut, true);
    assert.equal(result.exitCode, null);
    assert.equal(child.stdout.destroyed, true);
  });

  test("a normal end stops what the script left behind, and sets no late signal", async (t) => {
    const child = fakeChild(4244);
    const run = collectOutput(child, "test", 200);
    child.emit("close", 0);
    assert.deepEqual([(await run).exitCode, (await run).timedOut], [0, false]);
    assert.deepEqual(signals, [[-4244, "SIGKILL"]]);
    t.mock.timers.tick(10_000);
    assert.equal(signals.length, 1);
  });

  test("a stop of the server also stops the running script", async () => {
    const child = fakeChild(4245);
    const before = process.listenerCount("exit");
    const run = collectOutput(child, "test", 200);
    assert.equal(process.listenerCount("exit"), before + 1);
    process.listeners("exit").at(-1)();
    assert.deepEqual(signals, [[-4245, "SIGKILL"]]);
    child.emit("close", null);
    await run;
    assert.equal(process.listenerCount("exit"), before);
  });

  test("scripts start in their own process group", () => {
    assert.deepEqual(groupOptions, { detached: true });
  });
});
