import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFatalHandler } from "../../../lib/helpers/fatalErrors.js";
import { createCrashBreaker } from "../../../lib/helpers/crashBreaker.js";

function setup(t) {
  const seen = { logged: 0, exits: [] };
  let stopping = false;
  t.mock.method(console, "error", () => {});
  const onError = createFatalHandler({
    breaker: createCrashBreaker({ threshold: 5, windowMs: 60_000 }),
    isShuttingDown: () => stopping,
    log: { error: () => { seen.logged++; } },
    exit: (code) => seen.exits.push(code),
  });
  return { onError, seen, stop: () => { stopping = true; } };
}

test("five errors in a short time end the process", (t) => {
  const { onError, seen } = setup(t);
  for (let i = 0; i < 4; i++) onError("Uncaught exception", new Error("x"));
  assert.deepEqual(seen.exits, []);
  onError("Uncaught exception", new Error("x"));
  assert.deepEqual(seen.exits, [1]);
});

test("errors after the shutdown began do not count, so a restart still works (F-R4-A01-7)", (t) => {
  const { onError, seen, stop } = setup(t);
  stop();
  for (let i = 0; i < 20; i++) onError("Unhandled rejection", new Error("late"));
  assert.deepEqual(seen, { logged: 0, exits: [] });
});
