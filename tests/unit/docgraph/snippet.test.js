import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { snippetOf } from "../../../lib/docgraph/snippet.js";

describe("snippetOf", () => {
  test("short text comes back whole, with whitespace collapsed", () => {
    assert.equal(snippetOf("a  b\n c"), "a b c");
  });

  test("long text with no match is cut from the head", () => {
    const out = snippetOf("x".repeat(400));
    assert.equal(out, "x".repeat(320) + "…");
  });

  test("long text is windowed around the first matching term", () => {
    const text = "a".repeat(200) + " needle " + "b".repeat(400);
    const out = snippetOf(text, ["needle"]);
    assert.ok(out.startsWith("…"));
    assert.ok(out.includes("needle"));
    assert.ok(out.endsWith("…"));
  });
});
