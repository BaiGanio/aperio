import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { contractBackends } from "../../db/contract/backends.js";
import { setAllowlist } from "../../../../lib/routes/paths.js";

const skip = process.env.APERIO_E2E_POSTGRES_URL ? false : "APERIO_E2E_POSTGRES_URL not set";

describe("docgraph postgres backend on a live server (#532)", { skip }, () => {
  let backend, store, dir, indexer, pgBackend, bridgeTag;

  const remember = (relPath) => store.insert({
    type: "fact", title: `bridge ${relPath}`, content: `bridge memory for ${relPath}`,
    tags: ["docgraph", bridgeTag(`${dir}/${relPath}`)],
    importance: 3, tier: 2, source: "docgraph", confidence: 1.0,
  }, null);

  const enoent = () => Object.assign(new Error("ENOENT"), { code: "ENOENT" });

  const indexThenDelete = async (relPath) => {
    await writeFile(join(dir, relPath), `# ${relPath}\ncontent of ${relPath}`);
    await indexer.indexFile(store, dir, relPath, {});
    await rm(join(dir, relPath));
  };

  before(async () => {
    backend = (await contractBackends()).find((b) => b.name === "postgres");
    store = await backend.getStore();
    indexer = await import("../../../../lib/docgraph/indexer.js");
    pgBackend = await import("../../../../lib/docgraph/backends/postgres.js");
    ({ bridgeTag } = await import("../../../../lib/docgraph/memory-bridge.js"));
    dir = await mkdtemp(join(tmpdir(), "aperio-532-"));
    await setAllowlist([dir]);
  });

  after(async () => {
    if (store && dir) await indexer.deleteRepo(store, dir).catch(() => {});
    await setAllowlist([]);
    await backend?.teardown(store);
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  test("sweepMissing removes a file gone from disk, with its bridge memory", async () => {
    await writeFile(join(dir, "plain.md"), "# Plain\nplain content");
    await indexer.indexFile(store, dir, "plain.md", {});
    const memory = await remember("plain.md");

    await rm(join(dir, "plain.md"));
    const result = await indexer.sweepMissing(store, dir);

    assert.equal(result.removed, 1);
    assert.equal(await indexer.documentExists(store, dir, "plain.md"), false);
    assert.equal(await store.getById(memory.id), null);
  });

  test("sweepMissing spares a document reindexed between its scan and its delete", async () => {
    await indexThenDelete("revived.md");
    await indexThenDelete("gone-a.md");

    let fresh;
    const racingStat = async (p) => {
      if (!p.endsWith("revived.md")) return stat(p);
      await writeFile(join(dir, "revived.md"), "# Revived\nrewritten content");
      await indexer.indexFile(store, dir, "revived.md", {});
      fresh = await remember("revived.md");
      throw enoent();
    };
    const result = await pgBackend.sweepMissingFiles(store, dir, racingStat);

    assert.deepEqual(result.relPaths, ["gone-a.md"]);
    assert.ok(await store.getById(fresh.id));
    assert.equal(await indexer.documentExists(store, dir, "revived.md"), true);
  });

  test("sweepMissing spares a document recreated mid-scan with the same bytes", async () => {
    const body = "# Same\nbyte-identical content";
    await writeFile(join(dir, "same.md"), body);
    await indexer.indexFile(store, dir, "same.md", {});
    await rm(join(dir, "same.md"));
    await indexThenDelete("gone-b.md");

    let kept;
    const racingStat = async (p) => {
      if (!p.endsWith("same.md")) return stat(p);
      await writeFile(join(dir, "same.md"), body);
      const again = await indexer.indexFile(store, dir, "same.md", {});
      assert.equal(again.reason, "unchanged");
      kept = await remember("same.md");
      throw enoent();
    };
    const result = await pgBackend.sweepMissingFiles(store, dir, racingStat);

    assert.deepEqual(result.relPaths, ["gone-b.md"]);
    assert.ok(await store.getById(kept.id));
  });

  test("documentExists waits for an uncommitted delete and then reports it gone", async () => {
    await writeFile(join(dir, "locked.md"), "# Locked\nlocked content");
    await indexer.indexFile(store, dir, "locked.md", {});

    const deleter = await store.pool.connect();
    let settled = false;
    let check;
    try {
      await deleter.query("BEGIN");
      const { rows } = await deleter.query("SELECT id FROM docgraph_repos WHERE root_path=$1 FOR UPDATE", [dir]);
      await deleter.query("DELETE FROM docgraph_documents WHERE repo_id=$1 AND rel_path=$2", [rows[0].id, "locked.md"]);

      check = indexer.documentExists(store, dir, "locked.md").finally(() => { settled = true; });
      await delay(300);
      assert.equal(settled, false, "the check must block on the delete's repo lock");
      await deleter.query("COMMIT");
    } catch (err) {
      await deleter.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      deleter.release();
    }
    assert.equal(await check, false);
  });
});
