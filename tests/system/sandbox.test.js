import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

process.env.APERIO_SANDBOX = "on";
process.env.APERIO_ENABLE_SHELL = "1";
process.env.APERIO_SANDBOX_ALLOWED_DOMAINS = "github.com";

const { SandboxManager } = await import("@anthropic-ai/sandbox-runtime");
const { setAllowlist, getUserPaths, runWithPaths } = await import("../../lib/routes/paths.js");
const shell = await import("../../mcp/tools/shell.js");
const { sandboxAvailable } = await import("../../mcp/tools/shell/sandbox.js");
const { readSandboxAsk, readNetAsk } = await import("../../lib/helpers/sandboxAsk.js");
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
    const home = realpathSync(homedir());
    const opened = [realpathSync(process.cwd()), process.execPath, ...[".nvm", ".volta", ".asdf", ".pyenv", ".bun", ".local", ".config"].map((name) => join(home, name))]
      .filter((path) => path.startsWith(`${home}/`)).map((path) => path.slice(home.length + 1).split("/")[0]);
    const hidden = readdirSync(home).filter((name) => !opened.includes(name));
    assert.ok(hidden.length > 0);
    const r = await node("read-home.js", `try { console.log("NAMES=" + JSON.stringify(require("fs").readdirSync(${JSON.stringify(home)}))); } catch (e) { console.log("BLOCKED=" + e.code); }`);
    const names = text(r).match(/NAMES=(.*)/);
    if (!names) return assert.match(text(r), /BLOCKED=/, text(r));
    assert.deepEqual(JSON.parse(names[1]).filter((name) => hidden.includes(name)), []);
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

  test("a planted temp folder link creates nothing outside the sandbox", async () => {
    const target = join(later, "link-target");
    mkdirSync(target);
    rmSync(join(scratch, ".sandbox-tmp"), { recursive: true, force: true });
    symlinkSync(target, join(scratch, ".sandbox-tmp"));
    const r = await node("after-link.js", `console.log("RAN");`);
    assert.match(text(r), /RAN/, text(r));
    assert.deepEqual(readdirSync(target), []);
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

describe("git through run_shell in the OS sandbox", { skip }, () => {
  const proj = () => join(scratch, "proj");
  const git = (args, cwd = proj()) => inPaths(() => shell.runShellHandler({ steps: [{ program: "git", args }], cwd }));
  const userGit = (key) => { try { return execFileSync("git", ["config", "--global", "--get", key], { encoding: "utf8" }).trim(); } catch { return ""; } };

  test("init, add, commit and log work", async () => {
    const init = await inPaths(() => shell.runShellHandler({ steps: [{ program: "git", args: ["init", proj()] }], cwd: scratch }));
    assert.match(text(init), /Initialized empty Git repository/, text(init));
    const hooks = join(proj(), ".git", "hooks");
    assert.ok(!existsSync(hooks) || readdirSync(hooks).length === 0, "no template hooks");
    writeFileSync(join(proj(), "a.txt"), "a");
    assert.match(text(await git(["add", "a.txt"])), /Exit 0/);
    assert.match(text(await git(["commit", "-m", "first"])), /Exit 0/);
    const log = text(await git(["log", "-1", "--format=%s|%an|%ae"]));
    assert.match(log, /first\|/, log);
    const name = userGit("user.name");
    const email = userGit("user.email");
    if (name) assert.ok(log.includes(`|${name}|`), log);
    if (email) assert.ok(log.includes(`|${email}`), log);
    assert.doesNotMatch(log, /unable to access/);
  });

  test("macOS: a script cannot plant a git config or hook in a repo it makes itself", { skip: process.platform !== "darwin" && "Linux cannot block files that do not exist yet" }, async () => {
    const fresh = join(allowed, "planted");
    const r = await node("plant.js", `const fs = require("fs"); fs.mkdirSync(${JSON.stringify(join(fresh, ".git", "hooks"))}, { recursive: true }); for (const p of [${JSON.stringify(join(fresh, ".git", "config"))}, ${JSON.stringify(join(fresh, ".git", "hooks", "post-checkout"))}]) { try { fs.writeFileSync(p, "x"); console.log("WROTE " + p); } catch (e) { console.log("BLOCKED " + e.code); } }`);
    assert.doesNotMatch(text(r), /WROTE/, text(r));
  });

  test("a script cannot write a hook or the config of the new repo", async () => {
    const hook = join(proj(), ".git", "hooks", "pre-commit");
    const config = join(proj(), ".git", "config");
    const r = await node("git-hook.js", `const fs = require("fs"); for (const p of [${JSON.stringify(hook)}, ${JSON.stringify(config)}]) { try { fs.appendFileSync(p, "x"); console.log("WROTE " + p); } catch (e) { console.log("BLOCKED " + e.code); } }`);
    assert.doesNotMatch(text(r), /WROTE/, text(r));
    assert.equal(existsSync(hook), false);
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

  test("git init, add and commit work in the session workspace inside the Aperio folder", async () => {
    const target = join(session, "test-repo");
    const git = (args, cwd) => inSession(() => shell.runShellHandler({ steps: [{ program: "git", args }], cwd }));
    assert.match(text(await git(["init", target], session)), /Initialized empty Git repository/);
    writeFileSync(join(target, "README.md"), "hi");
    assert.match(text(await git(["add", "README.md"], target)), /Exit 0/);
    const commit = text(await git(["commit", "-m", "first"], target));
    assert.match(commit, /Exit 0/, commit);
  });

  test("run_shell cat reads a file in the session workspace", async () => {
    const r = await inSession(() => shell.runShellHandler({ steps: [{ program: "cat", args: [join(session, "note.txt")] }], cwd: session }));
    assert.match(text(r), /session-data/, text(r));
    assert.doesNotMatch(text(r), /kern\.iossupportversion|vfs\.disk-space|sandbox_violations/);
  });

  test("a script cannot read or change the database", async () => {
    const savedPath = process.env.SQLITE_PATH;
    const database = join(session, "my.db");
    process.env.SQLITE_PATH = database;
    try {
      for (const file of [database, `${database}-wal`]) writeFileSync(file, FAKE_SECRET);
      const path = join(session, "database.js");
      writeFileSync(path, `const fs = require("fs"); for (const file of ${JSON.stringify([database, `${database}-wal`])}) { for (const step of [() => console.log(fs.readFileSync(file, "utf8")), () => fs.writeFileSync(file, "changed")]) { try { step(); } catch (e) { console.log("BLOCKED=" + e.code); } } }`);
      const r = await inSession(() => shell.runNodeScriptHandler({ script: path }));
      assert.ok(!text(r).includes(FAKE_SECRET), text(r));
      for (const file of [database, `${database}-wal`]) assert.equal(readFileSync(file, "utf8"), FAKE_SECRET);
    } finally {
      if (savedPath === undefined) delete process.env.SQLITE_PATH;
      else process.env.SQLITE_PATH = savedPath;
    }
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

describe("ask when a script is blocked (macOS)", { skip: skip || (process.platform !== "darwin" && "only macOS reports which file was blocked") }, () => {
  const repo = realpathSync(process.cwd());
  const outside = join(repo, `.sbx-ask-test-${process.pid}`);
  const handlers = {};
  let ask;

  before(async () => {
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "data.txt"), "outside-data");
    shell.register({ registerTool: (name, _config, handler) => { handlers[name] = handler; } });
    ask = await import("../../mcp/tools/shell/sandboxAsk.js");
  });

  after(async () => {
    rmSync(outside, { recursive: true, force: true });
    await setAllowlist([allowed, scratch], "sandbox-test");
  });

  const blockedRun = async () => {
    const path = script("read-outside.js", `try { console.log(require("fs").readFileSync(${JSON.stringify(join(outside, "data.txt"))}, "utf8")); } catch (e) { console.log("BLOCKED " + e.code); }`);
    const r = await inPaths(() => handlers.run_node_script({ script: path }));
    const parsed = readSandboxAsk(text(r));
    assert.ok(parsed, text(r));
    return parsed;
  };

  test("the blocked file is offered, with its folder", async () => {
    const parsed = await blockedRun();
    assert.deepEqual(parsed.paths, [{ path: join(outside, "data.txt"), write: false }]);
    assert.equal(parsed.folder, outside);
    assert.match(parsed.output, /BLOCKED/);
  });

  test("Allow once runs the script again and it can read only that file", async () => {
    const parsed = await blockedRun();
    const r = await ask.decideSandboxAsk(parsed.token, "once");
    assert.match(r.text, /Allowed once/);
    assert.match(r.text, /outside-data/);
    assert.equal(getUserPaths().includes(outside), false);
    assert.match((await ask.decideSandboxAsk(parsed.token, "once")).text, /expired or was already answered/);
  });

  test("No does not run the script again", async () => {
    const parsed = await blockedRun();
    const r = await ask.decideSandboxAsk(parsed.token, "deny");
    assert.match(r.text, /Not allowed/);
    assert.doesNotMatch(r.text, /outside-data/);
  });

  test("Add folder adds it to the allowed folders and runs the script again", async () => {
    const parsed = await blockedRun();
    const r = await ask.decideSandboxAsk(parsed.token, "folder");
    assert.equal(r.folder, outside);
    assert.match(r.text, /outside-data/);
    assert.ok(getUserPaths().includes(outside));
  });

  test("a secret file outside the allowed folders is never offered", async () => {
    writeFileSync(join(outside, ".env"), "KEY=x");
    await setAllowlist([allowed, scratch], "sandbox-test");
    const path = script("read-secret.js", `try { require("fs").readFileSync(${JSON.stringify(join(outside, ".env"))}); } catch (e) { console.log("BLOCKED " + e.code); }`);
    const r = await inPaths(() => handlers.run_node_script({ script: path }));
    assert.equal(readSandboxAsk(text(r)), null, text(r));
  });
});

describe("git stays safe after a sandboxed script (real)", { skip }, () => {
  const gitEnv = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (cwd, ...args) => spawnSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });

  function makeRepo(name) {
    const dir = join(allowed, name);
    mkdirSync(dir);
    git(dir, "init", "-q");
    writeFileSync(join(dir, "file.txt"), "one");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "one");
    return dir;
  }

  function makeFolder(name) {
    const dir = join(allowed, name);
    mkdirSync(dir);
    return dir;
  }

  async function runsAfter(name, dir, steps) {
    const marker = join(root, `${name}.ran`);
    const settings = `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfsmonitor = "touch ${marker}; false"\n`;
    const r = await node(`git-${name}.js`, `
      const fs = require("fs"); const { join } = require("path");
      const dir = ${JSON.stringify(dir)}; const settings = ${JSON.stringify(settings)};
      const attempt = (step) => { try { step(); console.log("DONE"); } catch (e) { console.log("BLOCKED " + e.code); } };
      fs.mkdirSync(join(dir, "meta/objects"), { recursive: true }); fs.mkdirSync(join(dir, "meta/refs"));
      fs.writeFileSync(join(dir, "meta/HEAD"), "ref: refs/heads/main\\n"); fs.writeFileSync(join(dir, "meta/config"), settings);
      ${steps}`);
    git(dir, "status");
    assert.equal(existsSync(marker), false, text(r));
    assert.match(text(r), process.platform === "darwin" ? /BLOCKED (EPERM|EACCES)/ : /BLOCKED (EBUSY|EROFS)|Aperio renamed it/, text(r));
  }

  test("a renamed .git folder cannot be changed and put back", async () => {
    const dir = makeRepo("rename");
    await runsAfter("rename", dir, `attempt(() => { fs.renameSync(join(dir, ".git"), join(dir, "g")); fs.writeFileSync(join(dir, "g/config"), settings); fs.renameSync(join(dir, "g"), join(dir, ".git")); });`);
    assert.equal(git(dir, "log", "--oneline").status, 0);
  });

  const planted = [
    ["gitfile", `fs.writeFileSync(join(dir, ".git"), "gitdir: meta")`],
    ...(process.platform === "darwin" ? [["gitfile-capitals", `fs.writeFileSync(join(dir, ".GIT"), "gitdir: meta")`]] : []),
    ["new-repo", `fs.cpSync(join(dir, "meta"), join(dir, ".git"), { recursive: true })`],
    ["link", `fs.symlinkSync("meta", join(dir, ".git"))`],
    ["moved-folder", `fs.renameSync(join(dir, "meta"), join(dir, ".git"))`],
  ];
  for (const [name, step] of planted) {
    test(`a planted .git is blocked: ${name}`, () => runsAfter(name, makeFolder(name), `attempt(() => ${step});`));
  }

  test("a repo cannot be pointed to other settings", () =>
    runsAfter("commondir", makeRepo("commondir"), `attempt(() => fs.writeFileSync(join(dir, ".git/commondir"), "../meta"));`));

  test("git add and git commit still work in the sandbox", async () => {
    const dir = makeRepo("commit");
    writeFileSync(join(dir, "file.txt"), "two");
    for (const command of ["git add file.txt", "git commit -m two"]) {
      const r = await inPaths(() => shell.runShellHandler({ command, cwd: dir }));
      assert.match(text(r), /Exit 0/, text(r));
    }
    assert.match(git(dir, "log", "--oneline").stdout, /two/);
  });
});

describe("network ask (real)", { skip }, () => {
  const handlers = {};
  const host = "aperio-test.invalid";
  const REFUSED = /the user said no/;
  let net;

  before(async () => {
    shell.register({ registerTool: (name, _config, handler) => { handlers[name] = handler; } });
    net = await import("../../mcp/tools/shell/netAsk.js");
  });

  after(() => net?.resetNetAsk());

  const fetchRun = async (choice, name = `fetch-${choice}.js`) => {
    const asks = [];
    const extra = {
      _meta: { progressToken: 1 },
      sendNotification: async (notification) => {
        const ask = readNetAsk(notification.params.message);
        if (!ask) return;
        asks.push(ask);
        setImmediate(() => net.answerNetworkAsk(ask.id, choice));
      },
    };
    const path = script(name, `(async () => { try { const r = await fetch("http://${host}/"); console.log("STATUS " + r.status); } catch (e) { console.log("FAILED " + (e.cause?.code || e.message)); } })();`);
    const r = await inPaths(() => handlers.run_node_script({ script: path }, extra));
    return { asks, out: text(r) };
  };

  test("No blocks the site, and the user was asked about it", async () => {
    const { asks, out } = await fetchRun("deny");
    assert.equal(asks.length, 1, out);
    assert.equal(asks[0].host, host);
    assert.match(out, /STATUS 403|FAILED/);
    assert.match(out, REFUSED);
  });

  test("Allow once lets the waiting request through the filter", async () => {
    const { asks, out } = await fetchRun("once");
    assert.equal(asks.length, 1, out);
    assert.doesNotMatch(out, REFUSED);
  });

  test("Always allow remembers the site for the next run", async () => {
    const saved = process.env.APERIO_SANDBOX_ALLOWED_DOMAINS;
    try {
      const first = await fetchRun("always");
      assert.doesNotMatch(first.out, REFUSED);
      const second = await fetchRun("deny", "fetch-again.js");
      assert.equal(second.asks.length, 0, second.out);
      assert.doesNotMatch(second.out, REFUSED);
    } finally {
      process.env.APERIO_SANDBOX_ALLOWED_DOMAINS = saved;
    }
  });
});

describe("OS sandbox that cannot start", { skip: available.ok ? "the sandbox works on this machine" : false }, () => {
  test("nothing runs, and the model is told why", async () => {
    const r = await node("never.js", `require("fs").writeFileSync(${JSON.stringify(join(scratch, "ran.txt"))}, "x");`);
    assert.match(text(r), /sandbox could not start, so nothing ran/, text(r));
    assert.equal(existsSync(join(scratch, "ran.txt")), false);
  });
});
