import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { contractBackends } from "./contract/backends.js";
import { randomEmbedding } from "./contract/embeddings.js";

test("the duplicate check on SQLite lets other work run in between (F-R4-A20-8)", async () => {
  const [sqlite] = await contractBackends();
  const store = await sqlite.getStore();
  const twin = randomEmbedding();
  for (let i = 0; i < 400; i++) {
    await store.insert({ type: "fact", title: `m${i}`, content: `m${i}` }, i < 2 ? twin : randomEmbedding());
  }

  let turns = 0;
  let scanning = true;
  const count = () => { if (scanning) { turns++; setImmediate(count); } };
  setImmediate(count);
  const pairs = await store.findDuplicates(0.99);
  scanning = false;

  assert.ok(turns > 0, "the event loop got a turn during the scan");
  assert.deepEqual([pairs[0].title_a, pairs[0].title_b].sort(), ["m0", "m1"]);
  await sqlite.teardown(store);
});
