import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const saved = { sandbox: process.env.APERIO_SANDBOX, shell: process.env.APERIO_ENABLE_SHELL };

const { setAllowlist, getUserPaths, runWithPaths } = await import("../../../../lib/routes/paths.js");
const shell = await import("../../../../mcp/tools/shell.js");
const { decideSandboxAsk } = await import("../../../../mcp/tools/shell/sandboxAsk.js");
const { readSandboxAsk } = await import("../../../../lib/helpers/sandboxAsk.js");

const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-ask-run-")));
const scratch = join(root, "scratch");
const handlers = {};
const text = (r) => r.content[0].text;
let savedPaths;

const inPaths = (fn) => runWithPaths(getUserPaths(), getUserPaths(), scratch, fn);
function markerScript(name) {
  const marker = join(scratch, `${name}.ran`);
  const path = join(scratch, `${name}.js`);
  writeFileSync(path, `require("fs").writeFileSync(${JSON.stringify(marker)}, "x"); console.log("RAN");`);
  return { path, marker };
}

before(async () => {
  mkdirSync(scratch, { recursive: true });
  savedPaths = getUserPaths();
  await setAllowlist([scratch], "ask-run-test");
  shell.register({ registerTool: (name, _config, handler) => { handlers[name] = handler; } });
  Object.defineProperty(process, "platform", { value: "win32" });
  process.env.APERIO_SANDBOX = "auto";
});

after(async () => {
  Object.defineProperty(process, "platform", realPlatform);
  for (const [key, value] of [["APERIO_SANDBOX", saved.sandbox], ["APERIO_ENABLE_SHELL", saved.shell]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await setAllowlist(savedPaths, "ask-run-test");
  rmSync(root, { recursive: true, force: true });
});

describe("Windows (no OS sandbox): ask before each script", () => {
  test("nothing runs until the user answers", async () => {
    const { path, marker } = markerScript("first");
    const r = await inPaths(() => handlers.run_node_script({ script: path }));
    const ask = readSandboxAsk(text(r));
    assert.equal(ask?.kind, "run", text(r));
    assert.match(ask.target, /first\.js/);
    assert.equal(existsSync(marker), false);
  });

  test("Run runs it once, and the token cannot be used again", async () => {
    const { path, marker } = markerScript("second");
    const ask = readSandboxAsk(text(await inPaths(() => handlers.run_node_script({ script: path }))));
    const done = await decideSandboxAsk(ask.token, "once");
    assert.match(done.text, /RAN/);
    assert.equal(existsSync(marker), true);
    assert.match((await decideSandboxAsk(ask.token, "once")).text, /expired or was already answered/);
  });

  test("No does not run it", async () => {
    const { path, marker } = markerScript("third");
    const ask = readSandboxAsk(text(await inPaths(() => handlers.run_node_script({ script: path }))));
    assert.match((await decideSandboxAsk(ask.token, "deny")).text, /Not run/);
    assert.equal(existsSync(marker), false);
  });

  test("the shell stays off by default and does not ask", async () => {
    delete process.env.APERIO_ENABLE_SHELL;
    const r = await inPaths(() => handlers.run_shell({ command: "ls", cwd: scratch }));
    assert.equal(readSandboxAsk(text(r)), null);
    assert.match(text(r), /run_shell is disabled/);
  });

  test("a shell the user turned on asks before each command", async () => {
    process.env.APERIO_ENABLE_SHELL = "on";
    const r = await inPaths(() => handlers.run_shell({ command: "ls", cwd: scratch }));
    assert.equal(readSandboxAsk(text(r))?.target, "ls");
  });

  test("APERIO_SANDBOX=off runs at once, as the user chose", async () => {
    process.env.APERIO_SANDBOX = "off";
    try {
      const { path, marker } = markerScript("fourth");
      const r = await inPaths(() => handlers.run_node_script({ script: path }));
      assert.equal(readSandboxAsk(text(r)), null);
      assert.equal(existsSync(marker), true);
    } finally {
      process.env.APERIO_SANDBOX = "auto";
    }
  });
});
