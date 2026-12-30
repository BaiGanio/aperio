import "#require-box";
import { test, describe, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../lib/config.js";
import { ConfigError } from "../../../lib/config-resolver.js";
import { resolveProvider, providerModel, modelTag } from "../../../lib/providers/index.js";
import { proposeMemoryHandler } from "../../../lib/handlers/memory/memoryHandlers.js";

const PROVIDER_KEYS = [
  ["anthropic", "ANTHROPIC_MODEL"],
  ["claude-code", "ANTHROPIC_MODEL"],
  ["deepseek", "DEEPSEEK_MODEL"],
  ["gemini", "GEMINI_MODEL"],
  ["codex", "CODEX_MODEL"],
  ["llamacpp", "LLAMACPP_MODEL"],
];

const saved = new Map();
function setEnv(key, value) {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
  mock.restoreAll();
});

function withEmptyDefault(key, fn) {
  const entry = CONFIG.find((e) => e.key === key);
  const original = entry.default;
  entry.default = "";
  try { return fn(); } finally { entry.default = original; }
}

const registryDefault = (key) => CONFIG.find((e) => e.key === key).default;

describe("providerModel", () => {
  for (const [name, key] of PROVIDER_KEYS) {
    test(`${name}: registry default, then env, then override`, () => {
      setEnv(key, undefined);
      assert.equal(providerModel(name), registryDefault(key));
      setEnv(key, " my-model ");
      assert.equal(providerModel(name), "my-model");
      assert.equal(providerModel(name, "override-model"), "override-model");
    });
  }

  test("an empty model is a named ConfigError, not a TypeError", () => {
    setEnv("DEEPSEEK_MODEL", undefined);
    withEmptyDefault("DEEPSEEK_MODEL", () => {
      assert.throws(() => providerModel("deepseek"), (err) => err instanceof ConfigError && /DEEPSEEK_MODEL/.test(err.message));
    });
  });

  test("resolveProvider: deepseek with no model anywhere throws the named error", () => {
    setEnv("AI_PROVIDER", "deepseek");
    setEnv("DEEPSEEK_MODEL", undefined);
    withEmptyDefault("DEEPSEEK_MODEL", () => {
      assert.throws(() => resolveProvider(), (err) => err instanceof ConfigError && /AI_PROVIDER=deepseek/.test(err.message));
    });
  });

  test("resolveProvider: llamacpp reads LLAMACPP_MODEL through the registry", () => {
    setEnv("AI_PROVIDER", "llamacpp");
    setEnv("LLAMACPP_MODEL", "  ");
    assert.equal(resolveProvider().model, registryDefault("LLAMACPP_MODEL"));
  });
});

describe("modelTag", () => {
  test("deepseek with no DEEPSEEK_MODEL is tagged with the deepseek default", () => {
    setEnv("AI_PROVIDER", "deepseek");
    setEnv("DEEPSEEK_MODEL", undefined);
    assert.equal(modelTag(), registryDefault("DEEPSEEK_MODEL"));
  });

  test("gemini is tagged with GEMINI_MODEL", () => {
    setEnv("AI_PROVIDER", "gemini");
    setEnv("GEMINI_MODEL", "gemini-x");
    assert.equal(modelTag(), "gemini-x");
  });

  test("no provider set is tagged unknown, not an error", () => {
    setEnv("AI_PROVIDER", undefined);
    assert.equal(modelTag(), "unknown");
  });

  test("propose_memory saves the active provider model as source", async () => {
    setEnv("AI_PROVIDER", "codex");
    setEnv("CODEX_MODEL", "codex-y");
    let row;
    const store = { insertPending: async (r) => { row = r; return { ...r, id: "p1" }; } };
    await proposeMemoryHandler({ store }, { title: "t", content: "c" });
    assert.equal(row.source, "codex-y");
  });
});
