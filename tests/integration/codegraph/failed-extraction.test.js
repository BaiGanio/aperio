import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contractBackends, postgresSkipNotice } from "../db/contract/backends.js";
import { pickBackend as codeBackend } from "../../../lib/codegraph/indexer.js";
import { pickBackend as docBackend } from "../../../lib/docgraph/indexer.js";

postgresSkipNotice(test);

const symbol = (name) => ({
  symbols: [{ kind: "function", name, qualified: name, start_line: 1, end_line: 1, signature: null, doc: null }], edges: [],
});
const section = (text) => ({ title: text, summary: null, sections: [{ ord: 0, level: 1, heading: text, text }], refs: [] });

const graphs = {
  codegraph: {
    file: "a.js", pick: codeBackend, parsed: symbol,
    item: (root, extract) => ({ abs: join(root, "a.js"), rel: "a.js", ext: { fn: extract, lang: "js" } }),
    indexOne: (mod, store, root, extract) => mod.indexOneFile(store, root, "a.js", { fn: extract, lang: "js" }),
    content: async (mod, store, root) => (await mod.outline(store, { path: "a.js", repo: root })).symbols.map((s) => s.name).filter((name) => name !== "a.js"),
  },
  docgraph: {
    file: "a.md", pick: docBackend, parsed: section,
    item: (root, extract) => ({ abs: join(root, "a.md"), rel: "a.md", mime: "text/markdown", extract }),
    indexOne: (mod, store, root, extract) => mod.indexOneFile(store, root, "a.md", { mime: "text/markdown", extract }),
    content: async (mod, store, root) => (await mod.outline(store, { path: "a.md", folder: root }))?.sections.map((s) => s.heading) ?? [],
  },
};

for (const backend of await contractBackends()) {
  for (const [graph, g] of Object.entries(graphs)) {
    describe(`a file that could not be read is tried again [${graph}, ${backend.name}]`, () => {
      let store, mod, root;
      const works = (name) => async () => g.parsed(name);
      const fails = async () => { throw new Error("extraction failed"); };
      const indexAll = (extract) => mod.indexRepoFiles(store, root, (async function* () { yield g.item(root, extract); })(), { generateEmbedding: async () => null });
      const content = () => g.content(mod, store, root);

      before(async () => {
        store = await backend.getStore();
        mod = g.pick(store).mod;
        root = mkdtempSync(join(tmpdir(), "aperio-failed-"));
        writeFileSync(join(root, g.file), "one");
        await indexAll(works("first"));
      });
      after(async () => {
        if (graph === "codegraph") await mod.deleteRepo(store, root);
        else await mod.finalizeRepoDelete(store, root);
        rmSync(root, { recursive: true, force: true });
        await backend.teardown(store);
      });

      test("in a full index", async () => {
        writeFileSync(join(root, g.file), "two");
        assert.equal((await indexAll(fails)).skipped, 1);
        assert.deepEqual(await content(), ["first"], "the old content stays");
        assert.equal((await indexAll(works("second"))).changed, 1);
        assert.deepEqual(await content(), ["second"]);
        assert.equal((await indexAll(works("unused"))).changed, 0, "a good file is not read again");
      });

      test("a file that the database refuses does not stop the other files", async () => {
        const parsedOk = g.parsed("neighbour");
        const broken = graph === "codegraph"
          ? { symbols: [{ ...g.parsed("x").symbols[0], kind: null }], edges: [] }
          : { ...g.parsed("x"), sections: [{ ...g.parsed("x").sections[0], ord: null }] };
        const withNul = graph === "codegraph"
          ? { symbols: [{ ...g.parsed("nul").symbols[0], signature: "a\0b", doc: "c\0d" }], edges: [{ srcLocalId: undefined, kind: "calls", dst_unresolved: "e\0f" }] }
          : g.parsed("nul\0text");
        const files = { bad: broken, nul: withNul, good: parsedOk };
        const ending = g.file.split(".")[1];
        const items = Object.entries(files).map(([name, parsed]) => {
          writeFileSync(join(root, `${name}.${ending}`), name);
          const item = g.item(root, async () => parsed);
          return { ...item, abs: join(root, `${name}.${ending}`), rel: `${name}.${ending}` };
        });
        const counts = await mod.indexRepoFiles(store, root, (async function* () { yield* items; })(), { generateEmbedding: async () => null });
        assert.equal(counts.skipped, 1);
        assert.equal(counts.changed, 2);
        const args = { path: `good.${ending}`, repo: root, folder: root };
        assert.match(JSON.stringify(await mod.outline(store, args)), /neighbour/);
      });

      test("after a change of one file", async () => {
        writeFileSync(join(root, g.file), "three");
        await assert.rejects(g.indexOne(mod, store, root, fails), /extraction failed/);
        assert.deepEqual(await content(), ["second"]);
        assert.equal((await g.indexOne(mod, store, root, works("third"))).skipped, false);
        assert.deepEqual(await content(), ["third"]);
        assert.equal((await g.indexOne(mod, store, root, works("unused"))).reason, "unchanged");
      });
    });
  }
}
