import "#require-box";
import { describe, test, before, after, mock } from "node:test";
import assert from "node:assert/strict";

const { SandboxManager } = await import("@anthropic-ai/sandbox-runtime");
const { launchSpec, SandboxUnavailableError, shellAllowed } = await import("../../../mcp/tools/shell/sandbox.js");
const saved = process.env.APERIO_SANDBOX;
const WHY_OFF = process.platform === "win32" ? /sandbox is off on this machine/ : /cannot start/;

describe("when the OS sandbox cannot start", () => {
  before(() => {
    mock.method(SandboxManager, "isSupportedPlatform", () => false);
  });

  after(() => {
    mock.restoreAll();
    if (saved === undefined) delete process.env.APERIO_SANDBOX;
    else process.env.APERIO_SANDBOX = saved;
  });

  test("on: nothing runs, and the reason is given", async () => {
    process.env.APERIO_SANDBOX = "on";
    await assert.rejects(launchSpec(["node", "x.js"], "/tmp"), (err) => err instanceof SandboxUnavailableError && /no supported OS sandbox/.test(err.message));
  });

  test("auto: the program runs as before, without the sandbox and without secrets", async () => {
    process.env.APERIO_SANDBOX = "auto";
    process.env.FAKE_API_KEY = "secret-123";
    const spec = await launchSpec(["node", "x.js"], "/tmp");
    delete process.env.FAKE_API_KEY;
    assert.equal(spec.sandboxed, false);
    assert.equal(spec.file, "node");
    assert.deepEqual(spec.args, ["x.js"]);
    assert.equal(spec.env.FAKE_API_KEY, undefined);
  });

  test("the shell stays off by default, and says why", async () => {
    process.env.APERIO_SANDBOX = "auto";
    delete process.env.APERIO_ENABLE_SHELL;
    const gate = await shellAllowed();
    assert.equal(gate.ok, false);
    assert.match(gate.reason, WHY_OFF);
  });

  test("the shell is on when the user turns it on", async () => {
    process.env.APERIO_SANDBOX = "auto";
    process.env.APERIO_ENABLE_SHELL = "on";
    assert.equal((await shellAllowed()).ok, true);
    delete process.env.APERIO_ENABLE_SHELL;
  });

  test("auto: a second run does not try to start the sandbox again", async () => {
    process.env.APERIO_SANDBOX = "auto";
    const calls = SandboxManager.isSupportedPlatform.mock.callCount();
    await launchSpec(["node", "y.js"], "/tmp");
    assert.equal(SandboxManager.isSupportedPlatform.mock.callCount(), calls);
  });
});
