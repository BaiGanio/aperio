import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { safeReturnPath } from "../../../lib/auth/loginGate.js";

describe("safeReturnPath", () => {
  for (const path of ["/", "/codegraph-atlas", "/?chat=1&x=2"]) {
    test(`keeps ${path}`, () => assert.equal(safeReturnPath(path), path));
  }
  const bad = [
    undefined, "", "evil", "https://evil.test/", "//evil.test", "/\\evil.test", "/\t/evil.test",
    "/.//evil.test", "http://evil.test/", "/auth/logout", "/AUTH/callback", "/" + "a".repeat(2000),
  ];
  for (const path of bad) {
    test(`refuses ${JSON.stringify(path)?.slice(0, 40)}`, () => assert.equal(safeReturnPath(path), "/"));
  }
});
