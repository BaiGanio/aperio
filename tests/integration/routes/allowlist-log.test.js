import "#require-box";
import { test, describe, mock, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import logger from "../../../lib/helpers/logger.js";
import { setAllowlist, getUserPaths } from "../../../lib/routes/paths.js";

describe("every change to the allowed-folders list is logged with its source (#613)", () => {
  let original;
  let lines;
  before(() => { original = [...getUserPaths()]; });
  beforeEach(() => {
    lines = [];
    mock.method(logger, "info", (...a) => { lines.push(a.join(" ")); });
  });
  after(async () => {
    mock.restoreAll();
    await setAllowlist(original, "test cleanup");
  });

  test("adding a folder logs the folder and the source", async () => {
    await setAllowlist(["/tmp/aperio-613-a"], "settings panel");
    const line = lines.find((l) => l.includes("[allowlist]"));
    assert.ok(line, lines.join("\n"));
    assert.match(line, /settings panel/);
    assert.match(line, /added.*aperio-613-a/);
  });

  test("replacing a folder logs what was added and what was removed", async () => {
    await setAllowlist(["/tmp/aperio-613-a"], "settings panel");
    lines = [];
    await setAllowlist(["/tmp/aperio-613-b"], "api");
    const line = lines.find((l) => l.includes("[allowlist]"));
    assert.match(line, /added.*aperio-613-b/);
    assert.match(line, /removed.*aperio-613-a/);
  });

  test("saving the same list logs nothing", async () => {
    await setAllowlist(["/tmp/aperio-613-b"], "api");
    lines = [];
    await setAllowlist(["/tmp/aperio-613-b"], "api");
    assert.equal(lines.filter((l) => l.includes("[allowlist]")).length, 0);
  });
});
