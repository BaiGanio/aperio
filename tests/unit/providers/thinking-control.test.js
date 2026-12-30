import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { thinkingControl, thinkingDisabledByConfig } from "../../../lib/providers/thinking-control.js";

const local = (thinks, caps, { env = {}, locked = false } = {}) =>
  thinkingControl({ name: "llamacpp", model: "org/model" }, thinks, { env, capabilities: () => caps, locked: () => locked });
const cloud = (name, thinks, env = {}) =>
  thinkingControl({ name, model: "m" }, thinks, { env, capabilities: () => assert.fail("no local lookup for a cloud model"), locked: () => false });

describe("thinkingControl, llama.cpp", () => {
  const switchable = { thinks: true, source: "cache" };

  test("a model with a thinking switch in its template can be switched", () => {
    assert.deepEqual(local(true, switchable), { mode: "switch", on: true });
    assert.deepEqual(local(true, switchable, { env: { LLAMACPP_THINKING: "off" } }), { mode: "switch", on: false });
  });

  test("an environment lock is reported with the value in force", () => {
    assert.deepEqual(local(true, switchable, { env: { LLAMACPP_THINKING: "off" }, locked: true }), { mode: "env", on: false });
  });

  test("a thinking model without a template switch always thinks, also when the setting is off", () => {
    assert.deepEqual(local(true, { thinks: false, source: "cache" }, { env: { LLAMACPP_THINKING: "off" } }), { mode: "always", on: true });
  });

  test("a model that is on disk and does not think is none; one not on disk yet is unknown", () => {
    assert.deepEqual(local(false, { thinks: false, source: "cache" }), { mode: "none", on: false });
    assert.deepEqual(local(false, { source: "unknown" }), { mode: "unknown", on: false });
  });
});

describe("LLAMACPP_THINKING", () => {
  test("thinkingDisabledByConfig reads only an explicit off", () => {
    assert.equal(thinkingDisabledByConfig({ LLAMACPP_THINKING: "off" }), true);
    assert.equal(thinkingDisabledByConfig({ LLAMACPP_THINKING: " OFF " }), true);
    for (const v of [undefined, "", "on", "false", "0"]) {
      assert.equal(thinkingDisabledByConfig(v === undefined ? {} : { LLAMACPP_THINKING: v }), false, `${JSON.stringify(v)} keeps thinking on`);
    }
  });
});

describe("thinkingControl, cloud", () => {
  const sends = { mode: "cloud", on: true };
  const silent = { mode: "auto", on: null };

  test("a budget decides if Anthropic and Gemini send thinking text", () => {
    assert.deepEqual(cloud("anthropic", false, { ANTHROPIC_THINKING_BUDGET: "2048" }), sends);
    assert.deepEqual(cloud("anthropic", false), silent);
    assert.deepEqual(cloud("gemini", false, { GEMINI_THINKING_BUDGET: "1024" }), sends);
    assert.deepEqual(cloud("gemini", false, { GEMINI_THINKING_BUDGET: "0" }), silent);
  });

  test("Codex sends a summary unless it is none, and Claude Code never sends text", () => {
    assert.deepEqual(cloud("codex", false), sends);
    assert.deepEqual(cloud("codex", false, { CODEX_REASONING_SUMMARY: "none" }), silent);
    assert.deepEqual(cloud("claude-code", true), silent);
  });

  test("DeepSeek follows the model", () => {
    assert.deepEqual(cloud("deepseek", true), sends);
    assert.deepEqual(cloud("deepseek", false), silent);
  });
});
