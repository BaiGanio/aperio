import "#require-box";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

const keys = ["SQLITE_PATH", "EMBEDDING_PROVIDER", "DB_BACKEND"];
const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));

before(() => Object.assign(process.env, { SQLITE_PATH: ":memory:", EMBEDDING_PROVIDER: "none", DB_BACKEND: "sqlite" }));
after(() => {
  for (const key of keys) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

test("a folder that was removed in Settings stays removed at the next start", async () => {
  const { hydrateRuntime } = await import("../../../lib/server/hydrateRuntime.js");
  const { getUserPaths, isReadPathAllowed, isWritePathAllowed, setAllowlist } = await import("../../../lib/routes/paths.js");
  const { store } = await hydrateRuntime();
  const folder = "/work/indexed-project";
  store.db.prepare("INSERT INTO cg_repos (root_path) VALUES (?)").run(folder);
  store.db.prepare("INSERT INTO docgraph_repos (root_path) VALUES (?)").run(folder);
  await setAllowlist([]);

  await hydrateRuntime();

  assert.deepEqual(getUserPaths(), []);
  assert.deepEqual((await store.getSetting("allowed-paths")).paths, []);
  assert.equal(await isReadPathAllowed(folder), false);
  assert.equal(await isWritePathAllowed(folder), false);
});
