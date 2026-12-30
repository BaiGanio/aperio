import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeOldRuns, runNode } from "../../../scripts/run-boxed.js";

describe("a test run leaves nothing in the temp folder", () => {
  test("temp folders of the tests are deleted with the run", (t) => {
    const out = join(mkdtempSync(join(tmpdir(), "aperio-run-boxed-")), "made.txt");
    t.after(() => rmSync(join(out, ".."), { recursive: true, force: true }));
    const source = `
      const { mkdtempSync, writeFileSync } = require("node:fs");
      const { join } = require("node:path");
      const made = mkdtempSync(join(require("node:os").tmpdir(), "aperio-left-behind-"));
      writeFileSync(join(made, "data.txt"), "x");
      writeFileSync(${JSON.stringify(out)}, made);
    `;
    const { status } = runNode({ nodeArgs: ["-e", source], boxed: false });
    assert.equal(status, 0);
    const made = readFileSync(out, "utf8");
    assert.match(made, /aperio-test-runtime-/);
    assert.equal(existsSync(made), false);
  });

  test("folders of killed runs are deleted after a day, and new ones stay", (t) => {
    const temp = mkdtempSync(join(tmpdir(), "aperio-old-runs-"));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    const [old, fresh, other] = ["aperio-test-runtime-old", "aperio-test-runtime-new", "someone-else"].map((name) => join(temp, name));
    for (const dir of [old, fresh, other]) mkdirSync(dir);
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
    for (const dir of [old, other]) utimesSync(dir, twoDaysAgo, twoDaysAgo);
    removeOldRuns(temp);
    assert.deepEqual([old, fresh, other].map((dir) => existsSync(dir)), [false, true, true]);
  });
});
