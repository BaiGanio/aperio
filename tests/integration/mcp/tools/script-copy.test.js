import "#require-box";
import { after, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";

const childProcess = createRequire(import.meta.url)("child_process");
let launched = null;
mock.method(childProcess, "spawn", (_file, args) => {
  launched = { target: args[0], source: readFileSync(args[0], "utf8") };
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  child.stdout.end();
  child.stderr.end();
  process.nextTick(() => child.emit("close", 0));
  return child;
});

const savedSandbox = process.env.APERIO_SANDBOX;
process.env.APERIO_SANDBOX = "off";
const { runWithPaths } = await import("../../../../lib/routes/paths.js");
const { runNodeScriptHandler } = await import("../../../../mcp/tools/shell.js");

const CJS = "const os = require('os');\n";
const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-script-copy-")));
const work = join(root, "work");
const victim = join(root, "outside.txt");
const script = join(work, "payload.js");
const run = () => runWithPaths([work], [work], work, () => runNodeScriptHandler({ script }));

beforeEach(() => {
  launched = null;
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work);
  writeFileSync(script, CJS);
  writeFileSync(victim, "untouched");
});

after(() => {
  mock.restoreAll();
  if (savedSandbox === undefined) delete process.env.APERIO_SANDBOX;
  else process.env.APERIO_SANDBOX = savedSandbox;
  rmSync(root, { recursive: true, force: true });
});

describe("the temporary .cjs copy of a CommonJS script", () => {
  test("runs from the script folder and is removed", async () => {
    await run();
    assert.match(launched.target, /\.cjs$/);
    assert.equal(dirname(launched.target), work);
    assert.equal(launched.source, CJS);
    assert.deepEqual(readdirSync(work), ["payload.js"]);
  });

  test("never writes through a planted link", async () => {
    symlinkSync(victim, join(work, "payload.cjs"));
    await run();
    assert.equal(readFileSync(victim, "utf8"), "untouched");
    assert.equal(launched.source, CJS);
  });

  test("never creates the missing target of a planted link", async () => {
    const missing = join(root, "missing.txt");
    symlinkSync(missing, join(work, "payload.cjs"));
    await run();
    assert.equal(existsSync(missing), false);
  });

  test("keeps the user's own .cjs file with the same name", async () => {
    writeFileSync(join(work, "payload.cjs"), "mine");
    await run();
    assert.equal(readFileSync(join(work, "payload.cjs"), "utf8"), "mine");
  });
});
