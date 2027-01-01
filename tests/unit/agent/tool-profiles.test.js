import "#require-box";
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { TOOL_PROFILES, HOST_TOOL_PROFILES, CONFIRM_TOOLS, capToolsForWindow, capToolsForProvider, smallWindowTokens, smallWindowMaxTools, TOOL_SCHEMA_BUDGET_RATIO, isDocRepoInventoryIntent, isDocumentAggregationIntent, computeSchemaTokenCosts, filterVisionTools, filterSelfMemoryTools, filterPreExecutedTools, isShellAllowedFor, alwaysOnToolNames, BASELINE_TOOLS, CORE_TOOL_PROFILES } from "../../../lib/agent/tool-profiles.js";
import { CONFIRMABLE_TOOLS } from "../../../lib/helpers/confirmableTools.js";
import { applyConfigToEnv, configSettingKey } from "../../../lib/config-resolver.js";

describe("tool-profiles — confirm tool lists are the same object", () => {
  test("the settings tools are always loaded, and they go first when a very small window is full", () => {
    const always = alwaysOnToolNames();
    for (const name of TOOL_PROFILES.settings) assert.ok(always.has(name), name);
    const kept = capToolsForWindow(always, 8192);
    for (const name of ["recall", "remember", "read_file", "tool_search"]) assert.ok(kept.has(name), name);
    for (const name of TOOL_PROFILES.settings) assert.equal(kept.has(name), false, name);
  });

  test("CONFIRM_TOOLS === CONFIRMABLE_TOOLS", () => {
    assert.equal(CONFIRM_TOOLS, CONFIRMABLE_TOOLS,
      "CONFIRM_TOOLS (emit side) and CONFIRMABLE_TOOLS (accept side) must be the same Set; " +
      "adding a confirmable tool to only one list silently breaks either the confirm button " +
      "or the reply handler.");
  });
});

describe("tool-profiles — always-on profiles (#657)", () => {
  test("the core file group holds only the basic file tools", () => {
    assert.deepEqual([...TOOL_PROFILES["file-core"]].sort(), ["edit_file", "grep_files", "read_file", "write_file"]);
  });

  test("always-on is the baseline plus the core, and the core offers tool_search, load_skill and run_shell", () => {
    const core = new Set(CORE_TOOL_PROFILES.flatMap(p => [...(TOOL_PROFILES[p] ?? []), ...(HOST_TOOL_PROFILES[p] ?? [])]));
    assert.deepEqual([...alwaysOnToolNames()].sort(), [...new Set([...BASELINE_TOOLS, ...core])].sort());
    for (const name of ["tool_search", "load_skill", "run_shell", "read_file"]) assert.ok(core.has(name), name);
    assert.ok(!core.has("delete_file"));
  });

  test("the baseline keeps only everyday memory tools; the rest load on demand", () => {
    const always = alwaysOnToolNames();
    for (const name of ["recall", "remember", "propose_memory", "update_memory", "forget", "self_recall", "self_remember"]) assert.ok(always.has(name), name);
    for (const name of ["backfill_embeddings", "deduplicate_memories", "export_data", "import_data", "self_update", "self_forget", "self_wiki_write", "self_wiki_get"]) assert.ok(!always.has(name), name);
  });
});

describe("document intent helpers (used by the document preflight)", () => {
  test("detects explicit document-index inventory intent in either word order", () => {
    for (const prompt of [
      "What folders do you have indexed?",
      "List the indexed document folders",
      "show me your doc repos",
    ]) assert.equal(isDocRepoInventoryIntent(prompt), true, prompt);

    for (const prompt of [
      "Which code repositories are indexed?",
      "Scan this project folder",
      "Search the web for document indexing tools",
    ]) assert.equal(isDocRepoInventoryIntent(prompt), false, prompt);
  });

  test("money+aggregate language without a personal or corpus cue is NOT a document question", () => {
    // Regression: these satisfy the old money+aggregate-only check but are
    // ordinary, non-personal questions with no reference to the user's own
    // records — routing them to document preflight was the bug.
    for (const prompt of [
      "How much does fuel cost each month?",
      "How much does internet cost each month?",
      "What is the total monthly cost of groceries in a typical household?",
    ]) {
      assert.equal(isDocumentAggregationIntent(prompt), false, prompt);
    }
  });

  test("a personal pronoun or an indexed-folder mention restores the aggregation match", () => {
    for (const prompt of [
      "How much does fuel cost me each month?",
      "How much do I pay for internet each month?",
      "What's the total cost of groceries in my indexed folder each month?",
    ]) {
      assert.equal(isDocumentAggregationIntent(prompt), true, prompt);
    }
  });
});

describe("capToolsForWindow", () => {
  const bigWin = smallWindowTokens() + 1;
  const smallWin = 8191;
  const baseline = [...TOOL_PROFILES.memory, ...TOOL_PROFILES.self, ...TOOL_PROFILES.data];

  test("returns the same set when everything fits", () => {
    const names = new Set(["recall", "read_file", "db_query"]);
    assert.equal(capToolsForWindow(names, bigWin), names);
    assert.equal(capToolsForWindow(names, smallWin), names);
  });

  test("a small window caps the tool count", () => {
    const names = new Set(Array.from({ length: 20 }, (_, i) => `t${i}`).concat("recall"));
    assert.equal(capToolsForWindow(names, smallWin).size, smallWindowMaxTools());
  });

  test("keeps recall, then the core tools, then the baseline, before any loaded tool", () => {
    const schemaBudget = Math.floor(bigWin * TOOL_SCHEMA_BUDGET_RATIO);
    const names = new Set(["loaded_tool", ...baseline, "read_file", "tool_search"]);
    const schemaTokenCosts = new Map([...names].map(name => [name, 10]));
    schemaTokenCosts.set("loaded_tool", schemaBudget);
    const capped = capToolsForWindow(names, bigWin, { schemaTokenCosts });
    assert.ok(!capped.has("loaded_tool"), "the loaded tool that does not fit is left out");
    for (const name of ["recall", "read_file", "tool_search", ...baseline]) assert.ok(capped.has(name), name);
  });

  test("loading a new tool never pushes out a tool that was already kept", () => {
    const before = new Set(["recall", "read_file", "web_search", "db_query"]);
    const schemaTokenCosts = new Map([["recall", 100], ["read_file", 300], ["web_search", 500], ["db_query", 700], ["github_tool", 900]]);
    const keptBefore = capToolsForWindow(before, smallWin, { schemaTokenCosts });
    const keptAfter = capToolsForWindow(new Set([...before, "github_tool"]), smallWin, { schemaTokenCosts });
    for (const name of keptBefore) assert.ok(keptAfter.has(name), `${name} must stay after a new load`);
  });

  test("a loaded tool that does not fit is skipped, and a later one that fits is still kept", () => {
    const schemaBudget = Math.floor(smallWin * TOOL_SCHEMA_BUDGET_RATIO);
    const names = new Set(["recall", "huge_tool", "small_tool"]);
    const schemaTokenCosts = new Map([["recall", 100], ["huge_tool", schemaBudget], ["small_tool", 50]]);
    const capped = capToolsForWindow(names, smallWin, { schemaTokenCosts });
    assert.deepEqual([...capped], ["recall", "small_tool"]);
  });

  test("keeps the order it was given", () => {
    const names = new Set(["db_query", "recall", "read_file", "huge_tool"]);
    const schemaTokenCosts = new Map([["huge_tool", Math.floor(smallWin * TOOL_SCHEMA_BUDGET_RATIO) + 1]]);
    assert.deepEqual([...capToolsForWindow(names, smallWin, { schemaTokenCosts })], ["db_query", "recall", "read_file"]);
  });

  test("keeps non-llama.cpp provider tool contracts unchanged", () => {
    const names = new Set(["recall", "wiki_write", "wiki_get", "wiki_search", "wiki_list", "propose_wiki", ...baseline]);
    const schemaTokenCosts = new Map([...names].map(name => [name, 400]));
    for (const name of ["anthropic", "deepseek", "gemini", "claude-code", "codex"]) {
      assert.strictEqual(capToolsForProvider(names, { name, contextWindow: 11_264 }, { schemaTokenCosts }), names, name);
    }
  });
});

const cacheBustToolProfiles = () =>
  import(`../../../lib/agent/tool-profiles.js?t=${Date.now()}_${Math.random().toString(36).slice(2)}`);
const storeWith = (settings = {}) => ({ async getSettings() { return { ...settings }; } });

describe("tool-profile settings are read at call time", () => {
  let saved;
  beforeEach(() => { saved = { ...process.env }; });
  afterEach(() => { process.env = saved; });

  test("a module imported BEFORE applyConfigToEnv still sees the DB small-window tool cap", async () => {
    delete process.env.APERIO_SMALL_WINDOW_MAX_TOOLS;
    const mod = await cacheBustToolProfiles();
    await applyConfigToEnv(storeWith({ [configSettingKey("APERIO_SMALL_WINDOW_MAX_TOOLS")]: "7" }));
    assert.strictEqual(mod.smallWindowMaxTools(), 7);
  });

  test("a small-window tool cap set after import limits the tools", () => {
    process.env.APERIO_SMALL_WINDOW_TOKENS = "32768";
    process.env.APERIO_SMALL_WINDOW_MAX_TOOLS = "3";
    const names = new Set(["recall", "a", "b", "c", "d", "e"]);
    assert.equal(capToolsForWindow(names, 2048).size, 3);
  });
});

describe("computeSchemaTokenCosts", () => {
  test("estimates cost from a tool's serialized openai schema", () => {
    const schema = { function: { name: "recall", parameters: { type: "object", properties: { query: { type: "string" } } } } };
    const openaiByName = new Map([["recall", schema]]);
    const costs = computeSchemaTokenCosts(new Set(["recall"]), openaiByName);
    assert.strictEqual(costs.get("recall"), Math.max(1, Math.ceil(JSON.stringify(schema).length / 3)));
  });

  test("falls back to the bare name's length when no schema is registered for it", () => {
    const openaiByName = new Map();
    const costs = computeSchemaTokenCosts(new Set(["mystery_tool"]), openaiByName);
    assert.strictEqual(costs.get("mystery_tool"), Math.max(1, Math.ceil(JSON.stringify("mystery_tool").length / 3)));
  });

  test("cost is always at least 1", () => {
    const openaiByName = new Map([["x", {}]]);
    const costs = computeSchemaTokenCosts(new Set(["x"]), openaiByName);
    assert.ok(costs.get("x") >= 1);
  });
});

describe("filterVisionTools", () => {
  const IMAGE_TOOLS = new Set(["read_image", "preprocess_image", "describe_image", "recall", "remember"]);

  test("leaves tools untouched when the provider is not local", () => {
    const result = filterVisionTools(IMAGE_TOOLS, {
      hasInlineImage: true, standaloneVision: false, providerIsLocal: false, modelHandlesInlineImage: true,
    });
    assert.deepStrictEqual([...result].sort(), [...IMAGE_TOOLS].sort());
  });

  test("leaves tools untouched when there is no inline image", () => {
    const result = filterVisionTools(IMAGE_TOOLS, {
      hasInlineImage: false, standaloneVision: false, providerIsLocal: true, modelHandlesInlineImage: true,
    });
    assert.deepStrictEqual([...result].sort(), [...IMAGE_TOOLS].sort());
  });

  test("leaves tools untouched when the local model does not itself handle inline images", () => {
    const result = filterVisionTools(IMAGE_TOOLS, {
      hasInlineImage: true, standaloneVision: false, providerIsLocal: true, modelHandlesInlineImage: false,
    });
    assert.deepStrictEqual([...result].sort(), [...IMAGE_TOOLS].sort());
  });

  test("drops only the image-reading tools for a non-standalone vision turn on a capable local model", () => {
    const result = filterVisionTools(IMAGE_TOOLS, {
      hasInlineImage: true, standaloneVision: false, providerIsLocal: true, modelHandlesInlineImage: true,
    });
    assert.deepStrictEqual([...result].sort(), ["recall", "remember"]);
  });

  test("clears every tool for a standalone vision turn on a capable local model", () => {
    const result = filterVisionTools(IMAGE_TOOLS, {
      hasInlineImage: true, standaloneVision: true, providerIsLocal: true, modelHandlesInlineImage: true,
    });
    assert.strictEqual(result.size, 0);
  });
});

describe("filterSelfMemoryTools", () => {
  test("leaves self-memory/self-wiki tools untouched on a local provider", () => {
    const names = new Set(["self_recall", "self_update", "self_wiki_write", "recall"]);
    const result = filterSelfMemoryTools(names, { providerIsLocal: true });
    assert.deepStrictEqual([...result].sort(), [...names].sort());
  });

  test("drops all self-memory and self-wiki tools on a cloud provider", () => {
    const names = new Set(["self_recall", "self_update", "self_wiki_write", "self_wiki_get", "recall"]);
    const result = filterSelfMemoryTools(names, { providerIsLocal: false });
    assert.deepStrictEqual([...result], ["recall"]);
  });
});

// preflight auto-executes doc_manifest + doc_batch and their schemas were then
// withheld from the very request they were pre-executed for. On llama.cpp that
// is a 40→38 shift in a tools block the chat template renders at the front of
// the prompt, which cost a measured 262s of prefill on the 2026-08-13 WS2
// T-G2.3 gate and failed the run on the per-turn ceiling.

describe("filterPreExecutedTools", () => {
  const anthropic = [{ name: "doc_batch" }, { name: "doc_manifest" }, { name: "db_query" }];
  const preExecuted = new Set(["doc_manifest", "doc_batch"]);

  test("drops pre-executed tools for an ordinary provider", () => {
    const result = filterPreExecutedTools(anthropic, "anthropic", preExecuted);
    assert.deepStrictEqual(result.map(t => t.name), ["db_query"]);
  });

  test("keepStable returns the array untouched, preserving the cache prefix", () => {
    const result = filterPreExecutedTools(anthropic, "anthropic", preExecuted, { keepStable: true });
    assert.strictEqual(result, anthropic, "same reference — nothing rebuilt, nothing dropped");
  });

  test("an empty pre-executed set is a passthrough regardless of keepStable", () => {
    assert.strictEqual(filterPreExecutedTools(anthropic, "anthropic", new Set()), anthropic);
  });

  test("unwraps the openai function shape", () => {
    const openai = [{ function: { name: "doc_batch" } }, { function: { name: "db_query" } }];
    const result = filterPreExecutedTools(openai, "openai", preExecuted);
    assert.deepStrictEqual(result.map(t => t.function.name), ["db_query"]);
  });

  test("filters inside gemini functionDeclarations groups", () => {
    const gemini = [{ functionDeclarations: [{ name: "doc_batch" }, { name: "db_query" }] }];
    const result = filterPreExecutedTools(gemini, "gemini", preExecuted);
    assert.deepStrictEqual(result[0].functionDeclarations.map(t => t.name), ["db_query"]);
  });
});

describe("isShellAllowedFor", () => {
  let saved;
  beforeEach(() => { saved = process.env.APERIO_ENABLE_SHELL; });
  afterEach(() => { if (saved === undefined) delete process.env.APERIO_ENABLE_SHELL; else process.env.APERIO_ENABLE_SHELL = saved; });

  test("the documented value on enables the shell, like 1", () => {
    for (const v of ["on", "1", "true"]) {
      process.env.APERIO_ENABLE_SHELL = v;
      assert.equal(isShellAllowedFor(), true, v);
    }
  });

  test("off and 0 keep the shell off", () => {
    for (const v of ["off", "0"]) {
      process.env.APERIO_ENABLE_SHELL = v;
      assert.equal(isShellAllowedFor(), false, v);
    }
  });

  test("unset or auto follows the OS sandbox", () => {
    const savedSandbox = process.env.APERIO_SANDBOX;
    try {
      for (const v of [undefined, "auto"]) {
        if (v === undefined) delete process.env.APERIO_ENABLE_SHELL;
        else process.env.APERIO_ENABLE_SHELL = v;
        process.env.APERIO_SANDBOX = "off";
        assert.equal(isShellAllowedFor(), false, String(v));
        process.env.APERIO_SANDBOX = "on";
        assert.equal(isShellAllowedFor(), true, String(v));
      }
    } finally {
      if (savedSandbox === undefined) delete process.env.APERIO_SANDBOX;
      else process.env.APERIO_SANDBOX = savedSandbox;
    }
  });
});
