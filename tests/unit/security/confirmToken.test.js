import "#require-box";
import test from "node:test";
import assert from "node:assert/strict";
import { confirmToken } from "../../../lib/security/confirmToken.js";

const CONFIRM_TOKEN = /^(?:iss|del|wr|db|idx|tpl)_[a-z0-9]+$/;

test("a confirm token keeps the shape the chat and the terminal accept", () => {
  for (const prefix of ["iss", "del", "wr", "db", "idx", "tpl"]) {
    assert.match(confirmToken(prefix), CONFIRM_TOKEN);
  }
});

test("a confirm token carries 48 random bits, or more when asked", () => {
  assert.equal(confirmToken("db").length, "db_".length + 12);
  assert.equal(confirmToken("idx", 12).length, "idx_".length + 24);
});

test("confirm tokens do not come from Math.random", (t) => {
  t.mock.method(Math, "random", () => 0.5);
  assert.notEqual(confirmToken("wr"), confirmToken("wr"));
});
