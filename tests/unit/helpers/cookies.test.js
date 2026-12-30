import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readCookie } from "../../../lib/helpers/cookies.js";

describe("readCookie", () => {
  test("reads and decodes the named cookie", () => {
    assert.equal(readCookie("a=1; b=x%20y; c=3", "b"), "x y");
  });

  test("keeps equals signs inside the value", () => {
    assert.equal(readCookie("a=1==", "a"), "1==");
  });

  test("does not match a name that only ends the same", () => {
    assert.equal(readCookie("xb=1", "b"), null);
  });

  test("treats regex characters in the name as plain text", () => {
    assert.equal(readCookie("axb=1", "a.b"), null);
  });

  test("returns null for a missing header or a broken value", () => {
    assert.equal(readCookie(undefined, "a"), null);
    assert.equal(readCookie("a=%", "a"), null);
  });
});
