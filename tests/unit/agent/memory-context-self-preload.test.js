// tests/unit/agent/memory-context-self-preload.test.js
//
// APERIO_TOOLS=off (lib/config.js) is the minimal-prompt mode for slow
// hardware: besides the tool schemas and memory pointer, it also drops the
// preloaded self-notes. Any other value keeps the local self-notes preload.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryContext } from "../../../lib/agent/memory-context.js";

const silentLogger = { warn() {}, info() {} };

function withToolsEnv(value, fn) {
  const prev = process.env.APERIO_TOOLS;
  if (value === undefined) delete process.env.APERIO_TOOLS; else process.env.APERIO_TOOLS = value;
  return Promise.resolve(fn()).finally(() => {
    if (prev === undefined) delete process.env.APERIO_TOOLS; else process.env.APERIO_TOOLS = prev;
  });
}

function makeCtx() {
  const calls = [];
  const callTool = async (name) => { calls.push(name); return "1. [note] I keep answers short."; };
  const mc = createMemoryContext({ callTool, modelIsCapable: () => false, providerIsLocal: () => true, logger: silentLogger });
  return { mc, calls };
}

test("APERIO_TOOLS=off skips the self-notes preload without calling self_recall", () =>
  withToolsEnv("off", async () => {
    const { mc, calls } = makeCtx();
    assert.equal(await mc.refreshSelfMemCtx(), 0);
    assert.equal(mc.getSelfMemCtx(), "");
    assert.deepEqual(calls, []);
  }));

for (const value of [undefined, "on", ""]) {
  test(`APERIO_TOOLS=${JSON.stringify(value)} keeps the local self-notes preload`, () =>
    withToolsEnv(value, async () => {
      const { mc, calls } = makeCtx();
      assert.equal(await mc.refreshSelfMemCtx(), 1);
      assert.match(mc.getSelfMemCtx(), /I keep answers short/);
      assert.deepEqual(calls, ["self_recall"]);
    }));
}
