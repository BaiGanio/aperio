import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contractBackends, postgresSkipNotice, contractId } from "./backends.js";
import { randomEmbedding } from "./embeddings.js";
import { searchArticles } from "../../../../lib/handlers/wiki/wikiQueries.js";
import { hitRateAtK } from "../../../../lib/helpers/evalMetrics.js";

postgresSkipNotice(test);

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../../fixtures/recall-corpus/${name}`, import.meta.url), "utf-8"));
const CORPUS_MEMORIES = fixture("memories.json");
const CORPUS_QUERIES = fixture("corpus.json");
const fact = (title, content, over = {}) => ({ type: "fact", title, content, ...over });

for (const backend of await contractBackends()) {
  describe(`full-text search contract [${backend.name}]`, () => {
    let store;
    const inserted = [];
    before(async () => { store = await backend.getStore(); });
    after(async () => {
      for (const id of inserted) await store.delete(id).catch(() => {});
      await backend.teardown(store);
    });
    const insert = async (row) => {
      const saved = await store.insert(row);
      inserted.push(saved.id);
      return saved;
    };

    test("a sentence finds a memory that has only some of its words", async () => {
      const tag = contractId("sentence");
      await insert(fact("Nimbus uses NATS for events, not Kafka", "Chosen for low latency.", { tags: [tag] }));
      const hits = await store.recall({ query: "What event bus does the Nimbus service use?", mode: "fulltext", tags: [tag], limit: 5 });
      assert.equal(hits[0]?.title, "Nimbus uses NATS for events, not Kafka");
    });

    test("a title match ranks above a content-only match", async () => {
      const tag = contractId("title-weight");
      await insert(fact("Standup time", "Every day at ten.", { tags: [tag], importance: 1 }));
      await insert(fact("Weekly notes", "The standup moved, and the standup is short.", { tags: [tag], importance: 5 }));
      const hits = await store.recall({ query: "standup", mode: "fulltext", tags: [tag], limit: 5 });
      assert.deepEqual(hits.map((h) => h.title), ["Standup time", "Weekly notes"]);
    });

    test("operator characters in a query never throw", async () => {
      const tag = contractId("operators");
      await insert(fact("Meeting", "The meeting is at 21:00 in the foo-bar room.", { tags: [tag] }));
      for (const query of ["meeting at 21:00", "foo-bar", '"quoted', "*", "a AND (b", "NEAR(x y)", "^start", "a | b & !c"]) {
        const hits = await store.recall({ query, mode: "fulltext", tags: [tag], limit: 5 });
        assert.ok(Array.isArray(hits), query);
      }
      const hits = await store.recall({ query: "meeting at 21:00", mode: "fulltext", tags: [tag], limit: 5 });
      assert.equal(hits[0]?.title, "Meeting");
    });

    test("a self-note is found by a sentence that has only some of its words", async () => {
      const marker = contractId("selfword");
      const note = await store.insertSelf({ title: "Answer style", content: `I keep answers short ${marker}` });
      try {
        const hits = await store.recallSelf({ query: `how long should my answers be ${marker}`, mode: "fulltext", limit: 5 });
        assert.equal(hits[0]?.id, note.id);
      } finally {
        await store.deleteSelf?.(note.id).catch(() => {});
      }
    });

    test("wiki full-text search finds an article by a sentence", async () => {
      const slug = contractId("wiki-sentence");
      const marker = contractId("runbook").replaceAll("-", "");
      await store.proposeWikiDraft({ slug, title: `Deploy runbook ${marker}`, summary: "s", body_md: "Ship the pricing service on Thursday." });
      await store.publishWikiDraft(slug);
      const results = await searchArticles(store, async () => randomEmbedding(), { query: `how do we ship the pricing service ${marker}`, mode: "fulltext", limit: 5 });
      assert.equal(results[0]?.slug, slug);
    });

    test("recall corpus: full-text hit@5 is at least 20/24, train and holdout apart", async (t) => {
      const tag = contractId("corpus");
      for (const row of CORPUS_MEMORIES) await insert({ ...row, tags: [...row.tags, tag] });
      const rows = [];
      for (const q of CORPUS_QUERIES) {
        const hits = await store.recall({ query: q.query, mode: "fulltext", tags: [tag], limit: 5 });
        rows.push({ id: q.id, split: q.split, expectedTitles: q.expectedTitles, titles: hits.map((h) => h.title) });
      }
      const all = hitRateAtK(rows, 5);
      const train = hitRateAtK(rows.filter((r) => r.split === "train"), 5);
      const holdout = hitRateAtK(rows.filter((r) => r.split === "holdout"), 5);
      t.diagnostic(`fulltext hit@5: all ${all.toFixed(3)} · train ${train.toFixed(3)} · holdout ${holdout.toFixed(3)}`);
      assert.ok(all >= 20 / 24, `all ${all}`);
      assert.ok(train >= 12 / 16, `train ${train}`);
      assert.ok(holdout >= 6 / 8, `holdout ${holdout}`);
    });
  });
}
