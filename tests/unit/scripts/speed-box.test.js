import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { engineBox } from "../../../scripts/engine-box.js";
import { BENCHES, engineSettings } from "../../../scripts/run-bench.js";
import { withEngine } from "../../../scripts/with-engine.js";

const fakeEngine = (startResult) => {
  const calls = [];
  return {
    calls,
    options: {
      start: async () => { calls.push("start"); return startResult; },
      stop: async () => { calls.push("stop"); },
      onSignal: () => calls.push("signals"),
    },
  };
};

describe("speed tests in the box", () => {
  test("every speed test loads the guard before anything else", () => {
    for (const script of Object.values(BENCHES)) {
      assert.equal(readFileSync(script, "utf8").match(/^import[\s{"'*].*$/m)[0], 'import "#require-box";', script);
    }
  });

  test("the npm commands start the speed tests through the box", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    assert.equal(scripts["local:bench"], "node scripts/run-bench.js local");
    assert.equal(scripts["prefix:bench"], "node scripts/run-bench.js prefix");
    assert.equal(scripts["model-tier:pilot"], "node scripts/run-bench.js model-tier");
  });

  test("the box leaves Aperio in normal mode, not in test mode", () => {
    const { env } = engineBox({ env: {}, home: "/h", realpath: () => { throw new Error("missing"); }, command: "llama-server" });
    assert.ok("NODE_ENV" in env);
    assert.equal(env.NODE_ENV, undefined);
  });

  test("only engine settings are taken from .env, never keys or ports", () => {
    const read = () => "LLAMACPP_SERVE_CTX=1000\nLLAMACPP_PORT=8081\nDEEPSEEK_API_KEY=secret\n";
    assert.deepEqual(engineSettings({ env: { LLAMACPP_MODEL: "m" }, read }), { LLAMACPP_MODEL: "m", LLAMACPP_SERVE_CTX: "1000" });
  });

  test("a missing .env is fine", () => {
    assert.deepEqual(engineSettings({ env: {}, read: () => { throw new Error("ENOENT"); } }), {});
  });

  test("the engine is stopped after success", async () => {
    const { calls, options } = fakeEngine();
    assert.equal(await withEngine(async () => "done", options), "done");
    assert.deepEqual(calls, ["signals", "start", "stop"]);
  });

  test("the engine is stopped after a failure", async () => {
    const { calls, options } = fakeEngine();
    await assert.rejects(withEngine(async () => { throw new Error("boom"); }, options), /boom/);
    assert.deepEqual(calls, ["signals", "start", "stop"]);
  });

  test("no speed test runs when the engine did not start", async () => {
    const { options } = fakeEngine(false);
    await assert.rejects(withEngine(async () => assert.fail("must not run"), options), /did not start/);
  });
});
