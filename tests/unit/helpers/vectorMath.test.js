import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { cosineSimilarity } from "../../../lib/helpers/vectorMath.js";

const close = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

describe("cosineSimilarity", () => {
  test("identical direction scores 1", () => {
    close(cosineSimilarity([1, 2, 3], [2, 4, 6]), 1);
  });

  test("orthogonal vectors score 0", () => {
    assert.equal(cosineSimilarity([1, 0, 0], [0, 1, 0]), 0);
  });

  test("opposite vectors score -1", () => {
    close(cosineSimilarity([1, 2], [-1, -2]), -1);
  });

  test("a known angle gives the textbook value", () => {
    close(cosineSimilarity([0.8, 0.6], [1, 0]), 0.8);
  });

  test("a zero vector on either side scores 0", () => {
    assert.equal(cosineSimilarity([0, 0, 0], [1, 0, 0]), 0);
    assert.equal(cosineSimilarity([1, 0, 0], [0, 0, 0]), 0);
    assert.equal(cosineSimilarity([0, 0], [0, 0]), 0);
  });

  test("vectors of different length are not comparable", () => {
    assert.equal(cosineSimilarity([1, 0], [1, 0, 0]), null);
  });

  test("a missing vector is not comparable", () => {
    assert.equal(cosineSimilarity(null, [1]), null);
    assert.equal(cosineSimilarity([1], undefined), null);
  });

  test("typed arrays work like plain arrays", () => {
    close(cosineSimilarity(new Float32Array([0.8, 0.6]), new Float32Array([1, 0])), 0.8, 1e-6);
  });
});
