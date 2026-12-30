import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { devNull } from "node:os";
import { gitCreateLaunch } from "../../../mcp/tools/shell/gitCreate.js";

test("git init and clone get no hook templates and no user or system config", () => {
  for (const sub of ["init", "clone"]) {
    const launch = gitCreateLaunch(["git", sub, "-q", "/x"]);
    assert.equal(launch.sandboxed, false);
    assert.deepEqual(launch.args, [sub, "--template=", "-q", "/x"]);
    assert.equal(launch.env.GIT_CONFIG_GLOBAL, devNull);
    assert.equal(launch.env.GIT_CONFIG_NOSYSTEM, "1");
    assert.equal(launch.env.GIT_TERMINAL_PROMPT, "0");
  }
});

test("other git commands and other programs stay in the sandbox", () => {
  assert.equal(gitCreateLaunch(["git", "commit", "-m", "x"]), null);
  assert.equal(gitCreateLaunch(["node", "init"]), null);
});

test("no secrets from the server environment", () => {
  process.env.FAKE_TOKEN_FOR_TEST = "t";
  const launch = gitCreateLaunch(["git", "init", "/x"]);
  delete process.env.FAKE_TOKEN_FOR_TEST;
  assert.equal(launch.env.FAKE_TOKEN_FOR_TEST, undefined);
});
