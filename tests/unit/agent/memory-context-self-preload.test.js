import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryContext } from "../../../lib/agent/memory-context.js";

const silentLogger = { warn() {}, info() {} };

function makeCtx({ local }) {
  const calls = [];
  const callTool = async (name) => { calls.push(name); return "1. [note] I keep answers short."; };
  const mc = createMemoryContext({ callTool, modelIsCapable: () => false, providerIsLocal: () => local, logger: silentLogger });
  return { mc, calls };
}

test("a local provider preloads the self-notes", async () => {
  const { mc, calls } = makeCtx({ local: true });
  assert.equal(await mc.refreshSelfMemCtx(), 1);
  assert.match(mc.getSelfMemCtx(), /I keep answers short/);
  assert.deepEqual(calls, ["self_recall"]);
});

test("a cloud provider skips the self-notes preload without calling self_recall", async () => {
  const { mc, calls } = makeCtx({ local: false });
  assert.equal(await mc.refreshSelfMemCtx(), 0);
  assert.equal(mc.getSelfMemCtx(), "");
  assert.deepEqual(calls, []);
});
