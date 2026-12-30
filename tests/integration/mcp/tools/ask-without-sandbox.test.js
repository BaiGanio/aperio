import "#require-box";
import { describe, test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const KEYS = ["APERIO_SANDBOX", "APERIO_ENABLE_SHELL", "KUBERNETES_SERVICE_HOST"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

const { runWithPaths } = await import("../../../../lib/routes/paths.js");
const shell = await import("../../../../mcp/tools/shell.js");
const { decideSandboxAsk } = await import("../../../../mcp/tools/shell/sandboxAsk.js");
const { readSandboxAsk } = await import("../../../../lib/helpers/sandboxAsk.js");

const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-no-sandbox-")));
const scratch = join(root, "scratch");
const handlers = {};
const text = (r) => r.content[0].text;
const inPaths = (fn) => runWithPaths([scratch], [scratch], scratch, fn);

function markerScript(name) {
  const marker = join(scratch, `${name}.ran`);
  const path = join(scratch, `${name}.js`);
  writeFileSync(path, `require("fs").writeFileSync(${JSON.stringify(marker)}, "x"); console.log("RAN");`);
  return { path, marker };
}

describe("Linux without the sandbox programs", () => {
  before(() => {
    mkdirSync(scratch, { recursive: true });
    shell.register({ registerTool: (name, _config, handler) => { handlers[name] = handler; } });
    mock.method(SandboxManager, "isSupportedPlatform", () => true);
    mock.method(SandboxManager, "checkDependencies", () => ({ errors: ["bubblewrap (bwrap) not installed"], warnings: [] }));
    Object.defineProperty(process, "platform", { value: "darwin" });
    delete process.env.KUBERNETES_SERVICE_HOST;
    process.env.APERIO_SANDBOX = "auto";
    delete process.env.APERIO_ENABLE_SHELL;
  });

  after(() => {
    mock.restoreAll();
    Object.defineProperty(process, "platform", realPlatform);
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(root, { recursive: true, force: true });
  });

  test("a script waits for the user, and runs only after a yes", async () => {
    const { path, marker } = markerScript("first");
    const ask = readSandboxAsk(text(await inPaths(() => handlers.run_node_script({ script: path }))));
    assert.equal(ask?.kind, "run");
    assert.equal(existsSync(marker), false);
    assert.match((await decideSandboxAsk(ask.token, "once")).text, /RAN/);
    assert.equal(existsSync(marker), true);
  });

  test("the question says what is missing", async () => {
    const { path } = markerScript("second");
    assert.match(text(await inPaths(() => handlers.run_node_script({ script: path }))), /bubblewrap/);
  });

  test("a shell that the user turned on asks too, and stays off by default", async () => {
    assert.match(text(await inPaths(() => handlers.run_shell({ command: "ls", cwd: scratch }))), /run_shell is disabled/);
    process.env.APERIO_ENABLE_SHELL = "on";
    assert.equal(readSandboxAsk(text(await inPaths(() => handlers.run_shell({ command: "ls", cwd: scratch }))))?.kind, "run");
    delete process.env.APERIO_ENABLE_SHELL;
  });

  test("off means that the user wants no sandbox and no question", async () => {
    process.env.APERIO_SANDBOX = "off";
    const { path, marker } = markerScript("third");
    assert.equal(readSandboxAsk(text(await inPaths(() => handlers.run_node_script({ script: path })))), null);
    assert.equal(existsSync(marker), true);
    process.env.APERIO_SANDBOX = "auto";
  });
});
