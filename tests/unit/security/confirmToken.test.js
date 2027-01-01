import "#require-box";
import test from "node:test";
import assert from "node:assert/strict";
import { confirmToken, confirmTokenIn, isConfirmToken, TOKEN_PREFIXES } from "../../../lib/security/confirmToken.js";

test("a confirm token keeps the shape the chat and the terminal accept", () => {
  for (const prefix of ["iss", "del", "wr", "db", "idx", "tpl", "set"]) {
    assert.ok(TOKEN_PREFIXES.includes(prefix));
    const token = confirmToken(prefix);
    assert.match(token, /^[a-z]+_[a-z0-9]+$/);
    assert.equal(isConfirmToken(token), true);
    assert.equal(confirmTokenIn(`Token: ${token}`), token);
  }
  for (const wrong of ["abc_12", "set_", "set_A1", "x set_a1", null]) assert.equal(isConfirmToken(wrong), false);
});

test("a confirm token carries 48 random bits, or more when asked", () => {
  assert.equal(confirmToken("db").length, "db_".length + 12);
  assert.equal(confirmToken("idx", 12).length, "idx_".length + 24);
});

test("confirm tokens do not come from Math.random", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  assert.notEqual(confirmToken("wr"), confirmToken("wr"));
});
