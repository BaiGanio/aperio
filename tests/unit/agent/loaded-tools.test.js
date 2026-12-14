import { test } from "node:test";
import assert from "node:assert/strict";
import { createLoadedToolRegistry } from "../../../lib/agent/loaded-tools.js";

test("loaded names are kept per conversation and only grow", () => {
  const registry = createLoadedToolRegistry();
  const a = [];
  const b = [];
  assert.equal(registry.namesFor(a).size, 0);
  assert.deepEqual(registry.load(a, ["db_query", "db_query", "web_search"]), ["db_query", "web_search"]);
  assert.deepEqual(registry.load(a, ["db_query", "fetch_url"]), ["fetch_url"]);
  assert.deepEqual([...registry.namesFor(a)], ["db_query", "web_search", "fetch_url"]);
  assert.equal(registry.namesFor(b).size, 0);
});

test("a load with nothing new changes nothing", () => {
  const registry = createLoadedToolRegistry();
  const a = [];
  registry.load(a, ["db_query"]);
  const before = registry.namesFor(a);
  assert.deepEqual(registry.load(a, ["db_query"]), []);
  assert.equal(registry.namesFor(a), before);
});
