import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { outlineOf, readDocumentBatches, refsOf, toHit } from "../../../lib/docgraph/backendShared.js";

const textRow = (id, extra = {}) => ({ id, sha256: `h${id}`, mime: "text/markdown", title: `T${id}`, rel_path: `d${id}.md`, root_path: "/r/docs", text: `body ${id}`, ...extra });

describe("readDocumentBatches", () => {
  test("refreshes each candidate from the stored row and reads only integer ids", async () => {
    const identityIds = [];
    const textIds = [];
    const result = await readDocumentBatches(
      [{ id: 1, sha256: "forged", rel_path: "old.md", title: "old" }, { id: "x" }, { id: 2, sha256: "h2" }],
      {},
      {
        readIdentities: async (ids) => { identityIds.push(ids); return [{ id: 1, sha256: "h1", rel_path: "d1.md", title: null, mime: "text/markdown", root_path: "/r/docs" }]; },
        readTexts: async (ids) => { textIds.push(...ids); return ids.map((id) => textRow(id)); },
      },
    );
    assert.deepEqual(identityIds, [[1, 2]]);
    assert.ok(!textIds.includes(NaN));
    const doc1 = result.documents.find((d) => d.id === 1);
    assert.equal(doc1.rel_path, "d1.md");
    assert.equal(doc1.text, "body 1");
    assert.equal(doc1.bytes, Buffer.byteLength("body 1"));
  });

  test("skips the identity read when no candidate has an integer id", async () => {
    let asked = false;
    await readDocumentBatches([{ id: "x" }], {}, {
      readIdentities: async () => { asked = true; return []; },
      readTexts: async () => [],
    });
    assert.equal(asked, false);
  });

  test("stops with an AbortError when the signal is aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      readDocumentBatches([{ id: 1 }], { signal: ac.signal }, { readIdentities: async () => [], readTexts: async () => [textRow(1)] }),
      (e) => e.name === "AbortError",
    );
  });
});

describe("docgraph result shapes", () => {
  const r = { rel_path: "a.md", title: "A", mime: "text/markdown", root_path: "/r/docs", section_id: 3, heading: "H", level: 2, chunk_id: 9, chunk_text: "the needle is here" };

  test("toHit carries the document, section, chunk and snippet", () => {
    const hit = toHit(r, 0.5, ["needle"]);
    assert.deepEqual(hit.document, { rel_path: "a.md", title: "A", mime: "text/markdown", repo: "docs", root_path: "/r/docs" });
    assert.deepEqual(hit.section, { id: 3, heading: "H", level: 2 });
    assert.equal(hit.chunk_id, 9);
    assert.equal(hit.score, 0.5);
    assert.match(hit.snippet, /needle/);
  });

  test("outlineOf and refsOf name the repo folder", () => {
    assert.deepEqual(outlineOf("a.md", { title: "A", mime: "m", summary: "s", root_path: "/r/docs" }, []),
      { path: "a.md", title: "A", mime: "m", summary: "s", repo: "docs", root_path: "/r/docs", sections: [] });
    assert.deepEqual(refsOf("u", [{ ...r, kind: "url", value: "u" }]).matches[0],
      { kind: "url", value: "u", document: { rel_path: "a.md", title: "A", mime: "text/markdown", repo: "docs", root_path: "/r/docs" }, section: { id: 3, heading: "H" } });
  });
});
