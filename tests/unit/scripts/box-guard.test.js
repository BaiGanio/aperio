import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { isInsideBox, mustRefuse } from "../../../scripts/box-guard.js";
import { boxProfile } from "../../../scripts/test-box.js";

const failing = (code) => () => { throw Object.assign(new Error(code), { code }); };
const OUTSIDE_ON_PURPOSE = ["tests/system/", "tests/browser/"];

const testFiles = ["tests", "audit/tests"]
  .flatMap((dir) => readdirSync(dir, { recursive: true }).map((name) => path.posix.join(dir, name.split(path.sep).join("/"))))
  .filter((file) => file.endsWith(".test.js") && !OUTSIDE_ON_PURPOSE.some((dir) => file.startsWith(dir)));

describe("box guard", () => {
  test("a readable probe file means outside the box", () => {
    assert.equal(isInsideBox({ read: () => "text" }), false);
  });

  test("a missing probe file does not count as inside the box", () => {
    assert.equal(isInsideBox({ read: failing("ENOENT") }), false);
  });

  test("only a blocked probe file means inside the box", () => {
    assert.equal(isInsideBox({ read: failing("EPERM") }), true);
  });

  test("a test is refused only on macOS and only outside the box", () => {
    assert.equal(mustRefuse({ platform: "darwin", inside: () => false }), true);
    assert.equal(mustRefuse({ platform: "darwin", inside: () => true }), false);
    assert.equal(mustRefuse({ platform: "linux", inside: () => false }), false);
  });

  test("the box blocks the probe file", { skip: process.platform === "win32" && "the test box is only for macOS" }, () => {
    const profile = boxProfile({ writable: ["/t"], tag: "t", fakePrograms: "/repo/tests/bin", home: "/Users/me", root: "/repo", node: "/bin/node" });
    assert.ok(profile.includes('(deny file-read-data (literal "/repo/tests/box-probe.txt")'));
  });

  test("the guard does not import fs, so tests can still replace it with a fake one", () => {
    assert.doesNotMatch(readFileSync("scripts/box-guard.js", "utf8"), /^import /m);
  });

  test("every test file loads the guard before any other import", () => {
    assert.ok(testFiles.length > 400);
    const unguarded = testFiles.filter((file) => readFileSync(file, "utf8").match(/^import[\s{"'*].*$/m)?.[0] !== 'import "#require-box";');
    assert.deepEqual(unguarded, []);
  });
});
