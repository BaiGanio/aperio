import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countIndexed, embedEach, pickRepoMatch, readIndexable, readDocumentForIndex, sha256, toVec, withPgTransaction, withRepo } from "../../../lib/helpers/graphBackend.js";
import { backendCall, makeBackendPicker } from "../../../lib/helpers/graphIndexing.js";

function fakeStore() {
  const queries = [];
  let released = 0;
  const client = { query: async (sql) => { queries.push(sql); return { rows: [] }; }, release: () => { released++; } };
  return { store: { pool: { connect: async () => client } }, queries, released: () => released };
}

describe("withPgTransaction", () => {
  test("commits and releases after the work succeeds", async () => {
    const { store, queries, released } = fakeStore();
    const out = await withPgTransaction(store, async (client) => { await client.query("WORK"); return 7; });
    assert.equal(out, 7);
    assert.deepEqual(queries, ["BEGIN", "WORK", "COMMIT"]);
    assert.equal(released(), 1);
  });

  test("rolls back, releases and rethrows when the work fails", async () => {
    const { store, queries, released } = fakeStore();
    await assert.rejects(withPgTransaction(store, async () => { throw new Error("boom"); }), /boom/);
    assert.deepEqual(queries, ["BEGIN", "ROLLBACK"]);
    assert.equal(released(), 1);
  });

  test("keeps the work error when the rollback itself fails", async () => {
    const client = {
      query: async (sql) => { if (sql === "ROLLBACK") throw new Error("connection lost"); return { rows: [] }; },
      release: () => {},
    };
    const store = { pool: { connect: async () => client } };
    await assert.rejects(withPgTransaction(store, async () => { throw new Error("boom"); }), /boom/);
  });
});

describe("pickRepoMatch", () => {
  test("returns the one matching id", () => {
    assert.equal(pickRepoMatch([{ id: 4, root_path: "/a" }], "repo", "a"), 4);
  });

  test("throws a user-facing error when nothing matches", () => {
    assert.throws(() => pickRepoMatch([], "folder", "zz"), (e) => e.userFacing && e.message === "No indexed folder matches 'zz'.");
  });

  test("throws a user-facing error that names every match when ambiguous", () => {
    assert.throws(
      () => pickRepoMatch([{ id: 1, root_path: "/x/a" }, { id: 2, root_path: "/y/a" }], "repo", "a"),
      (e) => e.userFacing && e.message === "Ambiguous repo 'a' — matches: /x/a, /y/a",
    );
  });
});

describe("index loop helpers", () => {
  test("countIndexed counts and reports progress every 20th item", () => {
    const counts = { files: 0 };
    const seen = [];
    for (let i = 0; i < 41; i++) countIndexed(counts, "files", (c) => seen.push(c.files));
    assert.equal(counts.files, 41);
    assert.deepEqual(seen, [20, 40]);
    countIndexed(counts, "files");
    assert.equal(counts.files, 42);
  });

  test("embedEach writes only the embeddings that succeed", async () => {
    const written = [];
    const embed = async (text, kind) => {
      assert.equal(kind, "document");
      if (text === "bad") throw new Error("down");
      return text === "none" ? null : [text.length];
    };
    await embedEach([{ id: 1, text: "ok" }, { id: 2, text: "bad" }, { id: 3, text: "none" }, { id: 4, text: "fine" }], embed,
      async (id, vec) => { written.push([id, vec]); });
    assert.deepEqual(written, [[1, [2]], [4, [4]]]);
  });

  test("withRepo adds the root folder name", () => {
    assert.deepEqual(withRepo({ root_path: "/x/proj", path: "a.js" }), { root_path: "/x/proj", path: "a.js", repo: "proj" });
    assert.equal(withRepo(undefined), undefined);
  });
});

describe("readIndexable", () => {
  let dir;
  before(() => { dir = mkdtempSync(join(tmpdir(), "aperio-graph-backend-")); writeFileSync(join(dir, "a.md"), "hello"); });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("returns the bytes, stat and sha256 of a file", async () => {
    const { buf, st, hash, gone } = await readIndexable(dir, "a.md");
    assert.equal(gone, undefined);
    assert.equal(buf.toString(), "hello");
    assert.equal(st.size, 5);
    assert.equal(hash, sha256(Buffer.from("hello")));
  });

  test("readDocumentForIndex builds the document row fields", async () => {
    const { buf, meta } = await readDocumentForIndex(dir, "a.md", "text/markdown");
    assert.equal(buf.toString(), "hello");
    assert.equal(meta.relPath, "a.md");
    assert.equal(meta.mime, "text/markdown");
    assert.equal(meta.size, 5);
    assert.equal(meta.hash, sha256(Buffer.from("hello")));
    assert.ok(meta.mtime instanceof Date);
    assert.deepEqual((await readDocumentForIndex(dir, "nope.md", "text/markdown")).gone, { skipped: true, reason: "file gone" });
  });

  test("reports a missing file as skipped 'file gone'", async () => {
    const { gone } = await readIndexable(dir, "missing.md");
    assert.deepEqual(gone, { skipped: true, reason: "file gone" });
  });
});

describe("graph dispatch helpers", () => {
  const pg = { name: "pg", hello: async (_s, x) => `pg:${x}` };
  const lite = { name: "lite", hello: async (_s, x) => `lite:${x}` };
  const pick = makeBackendPicker(pg, lite);

  test("makeBackendPicker picks by store shape", () => {
    assert.equal(pick({ pool: {} }).kind, "postgres");
    assert.equal(pick({ db: {} }).kind, "sqlite");
    assert.equal(pick({}), null);
  });

  test("backendCall forwards to the backend or returns a fresh fallback", async () => {
    const hello = backendCall(pick, "hello", () => ({ none: true }));
    assert.equal(await hello({ db: {} }, 1), "lite:1");
    const a = await hello({}, 1);
    const b = await hello({}, 1);
    assert.deepEqual(a, { none: true });
    assert.notEqual(a, b);
  });

  test("toVec formats a pgvector literal", () => {
    assert.equal(toVec([1, 2.5]), "[1,2.5]");
  });
});
