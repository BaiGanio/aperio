import { test } from "node:test";
import assert from "node:assert/strict";
import { createLoadedToolRegistry } from "../../../lib/agent/loaded-tools.js";

test("loaded names are kept per conversation, only grow, and remember the turn they loaded on", () => {
  const registry = createLoadedToolRegistry();
  const a = [];
  const b = [];
  assert.deepEqual(registry.namesFor(a), []);
  assert.deepEqual(registry.load(a, ["db_query", "db_query", "web_search"], 1), ["db_query", "web_search"]);
  assert.deepEqual(registry.load(a, ["db_query", "fetch_url"], 2), ["fetch_url"]);
  assert.deepEqual(registry.namesFor(a), ["db_query", "web_search", "fetch_url"]);
  assert.deepEqual(registry.loadedAt(a, 1), ["db_query", "web_search"]);
  assert.deepEqual(registry.loadedAt(a, 2), ["fetch_url"]);
  assert.deepEqual(registry.namesFor(b), []);
});

test("a load with nothing new changes nothing", () => {
  const registry = createLoadedToolRegistry();
  const a = [];
  registry.load(a, ["db_query"], 1);
  assert.deepEqual(registry.load(a, ["db_query"], 3), []);
  assert.deepEqual(registry.loadedAt(a, 1), ["db_query"]);
  assert.deepEqual(registry.loadedAt(a, 3), []);
});
