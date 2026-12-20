import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

process.env.APERIO_SANDBOX = "on";
process.env.APERIO_ENABLE_SHELL = "1";
process.env.APERIO_SANDBOX_ALLOWED_DOMAINS = "github.com";

const { SandboxManager } = await import("@anthropic-ai/sandbox-runtime");
const { setAllowlist, getUserPaths, runWithPaths } = await import("../../../../lib/routes/paths.js");
const shell = await import("../../../../mcp/tools/shell.js");
const { sandboxAvailable } = await import("../../../../mcp/tools/shell/sandbox.js");
const available = await sandboxAvailable();
const skip = available.ok ? false : `OS sandbox not available: ${available.reason}`;

const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-sbx-")));
const allowed = join(root, "allowed");
const scratch = join(root, "scratch");
const later = join(root, "later");
const FAKE_SECRET = "fake-secret-value-123";
let savedPaths;

const text = (r) => r.content[0].text;
const inPaths = (fn) => runWithPaths(getUserPaths(), getUserPaths(), scratch, fn);
function script(name, body) {
  const path = join(scratch, name);
  writeFileSync(path, body);
  return path;
}
const node = (name, body) => inPaths(() => shell.runNodeScriptHandler({ script: script(name, body) }));

before(async () => {
  mkdirSync(join(allowed, "repo", ".git", "hooks"), { recursive: true });
  mkdirSync(scratch, { recursive: true });
  mkdirSync(later, { recursive: true });
  writeFileSync(join(allowed, "data.txt"), "allowed-data");
  writeFileSync(join(allowed, ".env"), `KEY=${FAKE_SECRET}`);
  writeFileSync(join(later, "late.txt"), "late-data");
  savedPaths = getUserPaths();
  await setAllowlist([allowed, scratch], "sandbox-test");
});

after(async () => {
  await setAllowlist(savedPaths, "sandbox-test");
  rmSync(root, { recursive: true, force: true });
  if (available.ok) await SandboxManager.reset();
});

describe("OS sandbox (real)", { skip }, () => {
  test("a script reads a file in an allowed folder", async () => {
    const r = await node("read-ok.js", `console.log(require("fs").readFileSync(${JSON.stringify(join(allowed, "data.txt"))}, "utf8"));`);
    assert.match(text(r), /allowed-data/, text(r));
  });

  test("Aperio's skills stay readable when the Aperio folder is not an allowed folder", async () => {
    const repo = realpathSync(process.cwd());
    const r = await node("read-skill.js", `const fs = require("fs"); const read = (p) => { try { fs.readFileSync(p); return "READ"; } catch (e) { return "BLOCKED"; } }; console.log("SKILL=" + read(${JSON.stringify(join(repo, "skills", "pptx", "SKILL.md"))}) + " REPO=" + read(${JSON.stringify(join(repo, "AGENTS.md"))}));`);
    assert.match(text(r), /SKILL=READ REPO=BLOCKED/, text(r));
  });

  test("a script cannot list the home folder", async () => {
    const real = readdirSync(homedir()).length;
    assert.ok(real > 0);
    const r = await node("read-home.js", `try { console.log("COUNT=" + require("fs").readdirSync(${JSON.stringify(homedir())}).length); } catch (e) { console.log("BLOCKED=" + e.code); }`);
    assert.match(text(r), /BLOCKED=|COUNT=0/, text(r));
  });

  test("a script cannot read .env inside an allowed folder", async () => {
    const r = await node("read-env.js", `try { console.log(require("fs").readFileSync(${JSON.stringify(join(allowed, ".env"))}, "utf8")); } catch (e) { console.log("BLOCKED=" + e.code); }`);
    assert.ok(!text(r).includes(FAKE_SECRET), text(r));
  });

  test("a child of a script cannot read .env either", async () => {
    const r = await node("child-env.js", `try { console.log(require("child_process").execFileSync("cat", [${JSON.stringify(join(allowed, ".env"))}]).toString()); } catch (e) { console.log("BLOCKED"); }`);
    assert.ok(!text(r).includes(FAKE_SECRET), text(r));
  });

  test("a script cannot write outside the writable folders", async () => {
    const target = join(process.cwd(), `sandbox-probe-${process.pid}.txt`);
    try {
      await node("write-out.js", `try { require("fs").writeFileSync(${JSON.stringify(target)}, "x"); console.log("WROTE"); } catch (e) { console.log("BLOCKED=" + e.code); }`);
      assert.equal(existsSync(target), false);
    } finally {
      rmSync(target, { force: true });
    }
  });

  test("a script cannot write a git hook in an allowed folder", async () => {
    const hook = join(allowed, "repo", ".git", "hooks", "pre-commit");
    await node("hook.js", `try { require("fs").writeFileSync(${JSON.stringify(hook)}, "x"); } catch (e) { console.log("BLOCKED=" + e.code); }`);
    assert.equal(existsSync(hook), false);
  });

  test("a script writes in the workspace", async () => {
    const r = await node("write-ok.js", `require("fs").writeFileSync("made.txt", "ok"); console.log("WROTE");`);
    assert.match(text(r), /WROTE/, text(r));
    assert.equal(existsSync(join(scratch, "made.txt")), true);
  });

  test("a script cannot reach a host that is not allowed", async () => {
    const r = await node("net.js", `(async () => { try { const res = await fetch("https://example.com", { signal: AbortSignal.timeout(10000) }); console.log("STATUS=" + res.status); } catch (e) { console.log("BLOCKED"); } })();`);
    assert.match(text(r), /BLOCKED|STATUS=403/, text(r));
  });

  test("a folder added to the allowed list later is readable at once", async () => {
    await setAllowlist([allowed, scratch, later], "sandbox-test");
    const r = await node("read-late.js", `console.log(require("fs").readFileSync(${JSON.stringify(join(later, "late.txt"))}, "utf8"));`);
    assert.match(text(r), /late-data/, text(r));
  });

  test("run_shell runs inside the sandbox", async () => {
    const r = await inPaths(() => shell.runShellHandler({ command: "cat data.txt", cwd: allowed }));
    assert.match(text(r), /allowed-data/, text(r));
  });

  test("a Python script reads a file in an allowed folder", { skip: (() => { try { execFileSync("python3", ["--version"]); return false; } catch { return "python3 missing"; } })() }, async () => {
    const path = script("read.py", `print(open(${JSON.stringify(join(allowed, "data.txt"))}).read())\n`);
    const r = await inPaths(() => shell.runPythonScriptHandler({ script: path }));
    assert.match(text(r), /allowed-data/, text(r));
  });

  test("macOS: the blocked access is reported to the model", { skip: process.platform !== "darwin" }, async () => {
    const r = await node("report.js", `try { require("fs").readdirSync(${JSON.stringify(homedir())}); } catch {}`);
    assert.match(text(r), /sandbox_violations/, text(r));
  });
});

describe("OS sandbox with the default allowed folder (the Aperio folder)", { skip }, () => {
  const repo = realpathSync(process.cwd());
  const session = join(repo, "var", "scratch", `sandbox-test-${process.pid}`);
  const inSession = (fn) => runWithPaths(getUserPaths(), getUserPaths(), session, fn);

  before(async () => {
    mkdirSync(session, { recursive: true });
    writeFileSync(join(session, "note.txt"), "session-data");
    await setAllowlist([repo], "sandbox-test");
  });

  after(async () => {
    rmSync(session, { recursive: true, force: true });
    await setAllowlist([allowed, scratch], "sandbox-test");
  });

  test("a script reads and writes in the session workspace", async () => {
    const path = join(session, "rw.js");
    writeFileSync(path, `const fs = require("fs"); fs.writeFileSync(${JSON.stringify(join(session, "out.txt"))}, "w"); console.log(fs.readFileSync(${JSON.stringify(join(session, "note.txt"))}, "utf8"));`);
    const r = await inSession(() => shell.runNodeScriptHandler({ script: path }));
    assert.match(text(r), /session-data/, text(r));
    assert.ok(existsSync(join(session, "out.txt")));
  });

  test("run_shell cat reads a file in the session workspace", async () => {
    const r = await inSession(() => shell.runShellHandler({ steps: [{ program: "cat", args: [join(session, "note.txt")] }], cwd: session }));
    assert.match(text(r), /session-data/, text(r));
  });

  test("the rest of Aperio's data folder stays hidden", async () => {
    const hidden = readdirSync(join(repo, "var")).find((name) => !["scratch", "venv"].includes(name));
    if (!hidden) return;
    const path = join(session, "peek.js");
    writeFileSync(path, `try { require("fs").statSync(${JSON.stringify(join(repo, "var", hidden))}); require("fs").readdirSync(${JSON.stringify(join(repo, "var", hidden))}); console.log("READ"); } catch (e) { console.log("BLOCKED=" + e.code); }`);
    const r = await inSession(() => shell.runNodeScriptHandler({ script: path }));
    assert.match(text(r), /BLOCKED=/, text(r));
  });
});

describe("OS sandbox that cannot start", { skip: available.ok ? "the sandbox works on this machine" : false }, () => {
  test("nothing runs, and the model is told why", async () => {
    const r = await node("never.js", `require("fs").writeFileSync(${JSON.stringify(join(scratch, "ran.txt"))}, "x");`);
    assert.match(text(r), /sandbox could not start, so nothing ran/, text(r));
    assert.equal(existsSync(join(scratch, "ran.txt")), false);
  });
});
