import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contractBackends, postgresSkipNotice } from "../db/contract/backends.js";
import * as code from "../../../lib/handlers/codegraph/codegraphHandlers.js";
import * as docs from "../../../lib/handlers/docgraph/docgraphHandlers.js";
import { indexRepo as indexCode } from "../../../lib/codegraph/indexer.js";
import { indexRepo as indexDocs } from "../../../lib/docgraph/indexer.js";
import { setAllowlist } from "../../../lib/routes/paths.js";

postgresSkipNotice(test);

const noEmbedding = { generateEmbedding: async () => null };

for (const backend of await contractBackends()) {
  describe(`a folder removed from the allowed folders [${backend.name}]`, () => {
    let store, ctx, base, kept, removed;
    const ask = async (handler, args = {}) => {
      const result = await handler(ctx, args);
      return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
    };
    const roots = (rows) => [...new Set(rows.map((r) => r.root_path ?? r.document?.root_path))];

    before(async () => {
      store = await backend.getStore();
      ctx = { store, ...noEmbedding, vectorEnabled: () => false };
      base = realpathSync(mkdtempSync(join(tmpdir(), "aperio-removed-")));
      [kept, removed] = ["kept-folder", "removed-folder"].map((name) => join(base, name));
      for (const [folder, own] of [[kept, "keptOnly"], [removed, "removedOnly"]]) {
        mkdirSync(folder);
        writeFileSync(join(folder, "a.js"), `export function sharedName() { return ${own}(); }\nexport function ${own}() { return "text of ${own}"; }\n`);
        writeFileSync(join(folder, "note.md"), `# Note\n\nzebrafish ${own} mail ${own}@example.com\n`);
      }
      await setAllowlist([kept, removed]);
      for (const folder of [kept, removed]) {
        await indexCode(store, folder, noEmbedding);
        await indexDocs(store, folder, noEmbedding);
      }
    });
    after(async () => {
      await setAllowlist([kept, removed]);
      for (const folder of [kept, removed]) {
        await ask(code.deleteRepoHandler, { path: folder });
        await ask(docs.deleteRepoHandler, { path: folder });
      }
      await setAllowlist([]);
      rmSync(base, { recursive: true, force: true });
      await backend.teardown(store);
    });

    test("both folders answer while both are allowed", async () => {
      assert.deepEqual(roots((await ask(code.searchHandler, { query: "sharedName" })).matches).sort(), [kept, removed]);
      assert.deepEqual(roots((await ask(docs.searchHandler, { query: "zebrafish" })).matches).sort(), [kept, removed]);
      assert.match((await ask(code.contextHandler, { qualified: "a.js::removedOnly" })).source, /text of removedOnly/);
    });

    test("code tools show nothing of the removed folder", async () => {
      await setAllowlist([kept]);
      assert.deepEqual(roots((await ask(code.searchHandler, { query: "sharedName" })).matches), [kept]);
      assert.deepEqual((await ask(code.searchHandler, { query: "removedOnly" })).matches, []);
      assert.deepEqual(roots((await ask(code.outlineHandler, { path: "a.js" })).symbols), [kept]);
      assert.equal((await ask(code.contextHandler, { qualified: "a.js::sharedName" })).root_path, kept);
      assert.equal((await ask(code.neighborsHandler, { qualified: "a.js::sharedName" })).error, undefined);
      assert.ok(!(await ask(code.reposHandler)).repos.some((r) => r.root_path === removed));
      const refused = [
        ask(code.contextHandler, { qualified: "a.js::removedOnly" }),
        ask(code.contextHandler, { qualified: "a.js::removedOnly", repo: removed }),
        ask(code.callersHandler, { qualified: "a.js::removedOnly" }),
        ask(code.calleesHandler, { qualified: "a.js::removedOnly" }),
        ask(code.neighborsHandler, { qualified: "a.js::removedOnly" }),
        ask(code.pathHandler, { from: "a.js::removedOnly", to: "a.js::sharedName" }),
        ask(code.insightsHandler, { repo: removed }),
        ask(code.graphHandler, { repo: "removed-folder" }),
      ];
      for (const answer of await Promise.all(refused)) assert.match(answer.error ?? "no error", /No (indexed|symbol)/);
    });

    test("document tools show nothing of the removed folder", async () => {
      await setAllowlist([kept, removed]);
      const query = { query: "zebrafish" };
      const all = (await ask(docs.searchHandler, query)).matches;
      const hidden = all.find((m) => m.document.root_path === removed);
      const { candidates } = await ask(docs.manifestHandler, query);
      assert.match(JSON.stringify(await ask(docs.batchHandler, { candidates })), /zebrafish removedOnly/);

      await setAllowlist([kept]);
      assert.deepEqual(roots((await ask(docs.searchHandler, query)).matches), [kept]);
      assert.equal((await ask(docs.outlineHandler, { path: "note.md" })).root_path, kept);
      assert.match((await ask(docs.contextHandler, { path: "note.md", chunk_id: hidden.chunk_id })).error, /No match/);
      assert.match((await ask(docs.contextHandler, { path: "note.md", section_id: hidden.section.id })).error, /No match/);
      assert.ok((await ask(docs.manifestHandler, query)).candidates.every((c) => c.root_path !== removed));
      assert.deepEqual((await ask(docs.refsHandler, { ref: "removedOnly@example.com" })).matches, []);
      assert.ok(!(await ask(docs.reposHandler)).repos.some((r) => r.root_path === removed));
      assert.doesNotMatch(JSON.stringify(await ask(docs.batchHandler, { candidates })), /zebrafish removedOnly/);
    });

    test("the panel still lists the removed folder, so the user can delete its index", async () => {
      await setAllowlist([kept]);
      ctx.listRemovedRepos = true;
      for (const handler of [code.reposHandler, docs.reposHandler]) {
        const { repos } = await ask(handler);
        assert.equal(repos.find((r) => r.root_path === removed).allowed, false);
        assert.equal(repos.find((r) => r.root_path === kept).allowed, true);
      }
      delete ctx.listRemovedRepos;
    });

    test("the folder answers again after the user adds it back", async () => {
      await setAllowlist([kept, removed]);
      assert.match((await ask(code.contextHandler, { qualified: "a.js::removedOnly" })).source, /text of removedOnly/);
    });
  });
}
