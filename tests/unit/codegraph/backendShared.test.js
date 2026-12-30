import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { callDepth, symbolEmbedText, walkCallEdges } from "../../../lib/codegraph/backendShared.js";

const edges = { 1: [2, 3], 2: [3, 4], 3: [1], 4: [5], 5: [] };
const row = (id) => ({ id, qualified: `q${id}`, kind: "function", name: `n${id}`, path: "a.js", root_path: "/r/proj", src_line: id });

describe("walkCallEdges", () => {
  test("walks hop by hop, skips seen symbols and stops at the depth", async () => {
    const asked = [];
    const out = await walkCallEdges(1, 2, async (frontier) => { asked.push(frontier); return frontier.flatMap((id) => edges[id].map(row)); });
    assert.deepEqual(asked, [[1], [2, 3]]);
    assert.deepEqual(out.map((r) => [r.hop, r.qualified]), [[1, "q2"], [1, "q3"], [2, "q4"]]);
    assert.deepEqual(out[0], { hop: 1, qualified: "q2", kind: "function", name: "n2", path: "a.js", root_path: "/r/proj", line: 2, repo: "proj" });
  });

  test("stops early when no new symbols are found", async () => {
    let calls = 0;
    const out = await walkCallEdges(5, 5, async (frontier) => { calls++; return frontier.flatMap((id) => edges[id].map(row)); });
    assert.deepEqual(out, []);
    assert.equal(calls, 1);
  });
});

describe("codegraph backend helpers", () => {
  test("callDepth keeps the depth between 1 and 5", () => {
    assert.deepEqual([0, 1, 3, 5, 9].map(callDepth), [1, 1, 3, 5, 5]);
  });

  test("symbolEmbedText joins the parts that are set", () => {
    assert.equal(symbolEmbedText({ name: "a", signature: "a(x)", doc: "Does a." }), "a. a(x). Does a.");
    assert.equal(symbolEmbedText({ name: "b", signature: null }), "b");
  });
});
