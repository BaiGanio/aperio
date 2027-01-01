import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contractBackends, postgresSkipNotice } from "../db/contract/backends.js";
import { createFolderIndexingService } from "../../../lib/services/folder-indexing.js";
import { createWatcherRegistry } from "../../../lib/helpers/watcher-registry.js";
import { deleteRepoHandler as deleteCode } from "../../../lib/handlers/codegraph/codegraphHandlers.js";
import { deleteRepoHandler as deleteDocs } from "../../../lib/handlers/docgraph/docgraphHandlers.js";
import { getCodegraphStatus } from "../../../lib/codegraph/status.js";
import { getDocgraphStatus } from "../../../lib/docgraph/status.js";
import { setAllowlist } from "../../../lib/routes/paths.js";

postgresSkipNotice(test);

const FILES = 1200;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const graphs = [
  { kind: "codegraph", target: "code", table: "cg_repos", remove: deleteCode, status: getCodegraphStatus },
  { kind: "docgraph", target: "documents", table: "docgraph_repos", remove: deleteDocs, status: getDocgraphStatus },
];

for (const backend of await contractBackends()) {
  describe(`a folder that is deleted during its first index stays deleted [${backend.name}]`, () => {
    let store, root;
    before(async () => {
      store = await backend.getStore();
      root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-delete-")));
      for (let i = 0; i < FILES; i++) {
        writeFileSync(join(root, `f${i}.js`), `export function f${i}() { return ${i}; }\n`);
        writeFileSync(join(root, `n${i}.md`), `# Note ${i}\n\ntext ${i}\n`);
      }
      await setAllowlist([root]);
    });
    after(async () => {
      await setAllowlist([]);
      rmSync(root, { recursive: true, force: true });
      await backend.teardown(store);
    });

    for (const { kind, target, table, remove, status } of graphs) {
      test(kind, async () => {
        const registry = createWatcherRegistry();
        const service = createFolderIndexingService({ store, watcherEvents: new EventEmitter(), watcherRegistry: registry });
        const started = await service.start({ path: root, target });
        let ended = false;
        started.settled.then(() => { ended = true; });
        await pause(60);
        assert.equal(ended, false, "the index must still run");

        await service.cancel(kind, root);
        await registry.stop(kind, root);
        await remove({ store }, { path: root });
        await started.settled;
        writeFileSync(join(root, "late.js"), "export function late() {}\n");
        await pause(600);

        assert.deepEqual(registry.list(), []);
        const sql = `SELECT root_path FROM ${table}`;
        const rows = store.pool ? (await store.pool.query(sql)).rows : store.db.prepare(sql).all();
        assert.ok(!rows.some((row) => row.root_path === root));
        assert.ok(!status().roots.some((entry) => entry.path === root));
        assert.notEqual(status().phase, "indexing");
        assert.equal(status().error, null);
        rmSync(join(root, "late.js"));
      });
    }
  });
}
