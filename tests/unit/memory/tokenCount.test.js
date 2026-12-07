import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { estimateTokens, headTailByTokens } from "../../../lib/memory/tokenCount.js";

describe("estimateTokens", () => {
  test("estimateTokens is ceil(chars / 3)", () => {
    assert.equal(estimateTokens(""), 0);
    assert.equal(estimateTokens("a"), 1);
    assert.equal(estimateTokens("abc"), 1);
    assert.equal(estimateTokens("abcd"), 2);
    assert.equal(estimateTokens("Прочетох"), 3);
  });

  test("null and undefined count as empty", () => {
    assert.equal(estimateTokens(undefined), 0);
    assert.equal(estimateTokens(null), 0);
  });
});

describe("headTailByTokens", () => {
  test("text that fits comes back whole", () => {
    assert.deepEqual(headTailByTokens("abcdef", 1, 1), { head: "abcdef", tail: "", omitted: 0 });
  });

  test("keeps head and tail by the same chars-per-token rule", () => {
    const text = "a".repeat(30) + "b".repeat(30) + "c".repeat(30);
    const r = headTailByTokens(text, 10, 10);
    assert.equal(r.head, "a".repeat(30));
    assert.equal(r.tail, "c".repeat(30));
    assert.equal(r.omitted, 10);
  });

  test("never cuts an emoji in half", () => {
    const text = "ab😀" + "x".repeat(30) + "😀yz";
    const r = headTailByTokens(text, 1, 1);
    assert.equal(r.head.isWellFormed(), true);
    assert.equal(r.tail.isWellFormed(), true);
  });
});
