import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createTokenCalibration, estimateTokens, headTailByTokens, scaleTokens } from "../../../lib/memory/tokenCount.js";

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

describe("scale", () => {
  test("scale multiplies the guess and rounds up", () => {
    assert.equal(estimateTokens("a".repeat(300), 0.75), 75);
    assert.equal(estimateTokens("a".repeat(300), 1.2), 120);
    assert.equal(scaleTokens(10, 0.55), 6);
  });

  test("headTailByTokens cuts by the scaled chars per token", () => {
    const text = "a".repeat(60) + "b".repeat(60) + "c".repeat(60);
    const r = headTailByTokens(text, 10, 10, 0.5);
    assert.equal(r.head, "a".repeat(60));
    assert.equal(r.tail, "c".repeat(60));
    assert.equal(r.omitted, 10);
  });

  test("a scaled cut never splits an emoji", () => {
    const text = "ab😀" + "x".repeat(30) + "😀yz";
    const r = headTailByTokens(text, 1, 1, 0.7);
    assert.equal(r.head.isWellFormed(), true);
    assert.equal(r.tail.isWellFormed(), true);
  });
});

describe("createTokenCalibration", () => {
  test("starts at 1", () => {
    assert.equal(createTokenCalibration().ratio, 1);
  });

  test("the first real count sets the ratio", () => {
    const c = createTokenCalibration();
    c.expect(1000);
    assert.deepEqual(c.observe(750), { real: 750, guess: 1000, predicted: 1000, sample: 0.75, ratio: 0.75 });
  });

  test("later counts move the ratio half way", () => {
    const c = createTokenCalibration();
    c.expect(1000);
    c.observe(750);
    c.expect(1000);
    const s = c.observe(1000);
    assert.equal(s.predicted, 750);
    assert.equal(c.ratio, 0.875);
  });

  test("the ratio stays between 0.5 and 1.5", () => {
    const high = createTokenCalibration();
    high.expect(1000);
    high.observe(5000);
    assert.equal(high.ratio, 1.5);
    const low = createTokenCalibration();
    low.expect(1000);
    low.observe(100);
    assert.equal(low.ratio, 0.5);
  });

  test("a count with no guess, a zero count or a zero guess changes nothing", () => {
    const c = createTokenCalibration();
    assert.equal(c.observe(500), null);
    c.expect(0);
    assert.equal(c.observe(500), null);
    c.expect(1000);
    assert.equal(c.observe(0), null);
    assert.equal(c.ratio, 1);
  });

  test("one guess is used by one count only", () => {
    const c = createTokenCalibration();
    c.expect(1000);
    c.observe(800);
    assert.equal(c.observe(400), null);
    assert.equal(c.ratio, 0.8);
  });
});
