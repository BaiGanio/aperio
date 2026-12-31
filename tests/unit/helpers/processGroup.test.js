import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { signalGroup } from "../../../lib/helpers/processGroup.js";

function windows(status) {
  const calls = [];
  const run = (program, args) => { calls.push([program, args]); return { status }; };
  return { calls, result: signalGroup(4242, "SIGTERM", { platform: "win32", run }) };
}

test("Windows: stops the program and all programs that it started", (t) => {
  const kill = t.mock.method(process, "kill", () => { throw new Error("must not be used on Windows"); });
  const { calls, result } = windows(0);
  assert.equal(result, true);
  assert.deepEqual(calls, [["taskkill", ["/PID", "4242", "/T", "/F"]]]);
  assert.equal(kill.mock.callCount(), 0);
});

test("Windows: a program that is already gone counts as stopped, a refusal does not", () => {
  assert.equal(windows(128).result, true);
  assert.equal(windows(1).result, false);
  assert.equal(windows(null).result, false);
});

test("macOS and Linux: the signal goes to the whole group", (t) => {
  const kill = t.mock.method(process, "kill", () => true);
  assert.equal(signalGroup(4242, "SIGTERM", { platform: "linux" }), true);
  assert.deepEqual(kill.mock.calls[0].arguments, [-4242, "SIGTERM"]);
});
