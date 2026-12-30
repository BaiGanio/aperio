import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLoadedToolRegistry } from "../../../lib/agent/loaded-tools.js";

test("loaded names are kept per conversation, only grow, and keep their load order", () => {
  const registry = createLoadedToolRegistry();
  const a = [];
  const b = [];
  assert.deepEqual(registry.namesFor(a), []);
  assert.deepEqual(registry.load(a, ["db_query", "db_query", "web_search"]), ["db_query", "web_search"]);
  assert.deepEqual(registry.load(a, ["fetch_url", "db_query"]), ["fetch_url"]);
  assert.deepEqual(registry.namesFor(a), ["db_query", "web_search", "fetch_url"]);
  assert.deepEqual(registry.namesFor(b), []);
});

test("a load with nothing new changes nothing", () => {
  const registry = createLoadedToolRegistry();
  const a = [];
  registry.load(a, ["db_query"]);
  assert.deepEqual(registry.load(a, ["db_query"]), []);
  assert.deepEqual(registry.namesFor(a), ["db_query"]);
});
