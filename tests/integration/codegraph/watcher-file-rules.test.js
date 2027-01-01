import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contractBackends } from "../db/contract/backends.js";
import * as code from "../../../lib/codegraph/indexer.js";
import * as docs from "../../../lib/docgraph/indexer.js";
import { startWatcher as watchCode } from "../../../lib/codegraph/watcher.js";
import { startWatcher as watchDocs } from "../../../lib/docgraph/watcher.js";
import { setAllowlist } from "../../../lib/routes/paths.js";

const graphs = [
  { name: "codegraph", ext: "js", text: (word) => `export function ${word}() {}\n`, indexer: code, watch: watchCode, rows: "SELECT path AS rel FROM cg_files ORDER BY path" },
  { name: "docgraph", ext: "md", text: (word) => `# ${word}\n`, indexer: docs, watch: watchDocs, rows: "SELECT rel_path AS rel FROM docgraph_documents ORDER BY rel_path" },
];
const noEmbedding = { generateEmbedding: async () => null };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sqlite = (await contractBackends()).find((backend) => backend.name === "sqlite");

for (const { name, ext, text, indexer, watch, rows } of graphs) {
  describe(`the watcher of ${name} indexes only what the first scan would index`, { skip: process.platform === "win32" && "links need admin rights" }, () => {
    let store, base, root, outside;
    const indexed = () => store.db.prepare(rows).all().map((row) => row.rel);
    const put = (folder, rel, word) => writeFileSync(join(folder, rel), text(word));

    before(async () => {
      store = await sqlite.getStore();
      base = realpathSync(mkdtempSync(join(tmpdir(), "aperio-rules-")));
      [root, outside] = ["root", "outside"].map((folder) => join(base, folder));
      for (const folder of [root, outside, join(root, ".dot"), join(root, "sub")]) mkdirSync(folder);
      put(root, `first.${ext}`, "first");
      put(outside, `far.${ext}`, "far");
      await setAllowlist([root]);
    });
    after(async () => {
      await setAllowlist([]);
      rmSync(base, { recursive: true, force: true });
      await sqlite.teardown(store);
    });

    test("new links, dot files and linked folders stay out; a normal file comes in", async () => {
      const handle = await watch(store, root, undefined, noEmbedding);
      symlinkSync(join(outside, `far.${ext}`), join(root, `link.${ext}`));
      symlinkSync(outside, join(root, "linked-folder"));
      put(root, `.env.${ext}`, "dot");
      put(root, `.dot/a.${ext}`, "dotFolder");
      put(root, `sub/normal.${ext}`, "normal");
      await pause(1800);
      put(outside, `far.${ext}`, "changed");
      await pause(1200);
      await handle.stop();
      assert.deepEqual(indexed(), [`first.${ext}`, `sub/normal.${ext}`]);
    });

    test("a link is refused also when it is asked for directly, and replaces nothing", async () => {
      const result = await indexer.indexFile(store, root, `link.${ext}`);
      assert.deepEqual([result.skipped, result.reason], [true, "refused"]);
      assert.equal((await indexer.indexFile(store, root, `linked-folder/far.${ext}`)).reason, "refused");
      assert.equal((await indexer.indexFile(store, root, `.env.${ext}`)).reason, "refused");
    });

    test("a file that became a link is removed at the next start", async () => {
      renameSync(join(root, `first.${ext}`), join(base, `moved.${ext}`));
      symlinkSync(join(base, `moved.${ext}`), join(root, `first.${ext}`));
      await indexer.sweepMissing(store, root);
      assert.deepEqual(indexed(), [`sub/normal.${ext}`]);
    });
  });
}
