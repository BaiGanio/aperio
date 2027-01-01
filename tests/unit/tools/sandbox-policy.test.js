import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { sandboxPolicy, quoteArgv, carveDeny, gitIdentity, resetGitIdentity, dropHarmlessViolations } from "../../../mcp/tools/shell/sandbox.js";
import { gitWriteDenies, guardGitEntryOnly } from "../../../mcp/tools/shell/gitGuard.js";
import { askBeforeRun, sandboxWanted, shellOffered, shellSetting } from "../../../lib/helpers/sandboxMode.js";

function withEnv(key, value, fn) {
  const saved = process.env[key];
  const set = (next) => { if (next === undefined) delete process.env[key]; else process.env[key] = next; };
  set(value);
  try { fn(); } finally { set(saved); }
}

const macAndLinux = { skip: process.platform === "win32" && "Windows has no OS sandbox" };
const base = "/Users/u/aperio";
const input = {
  platform: "darwin",
  home: "/Users/u",
  base,
  readRoots: [base, "/Users/u/Docs"],
  writeRoots: [base + "/var/scratch", "/Users/u/Docs"],
  tmpDir: base + "/var/scratch/.sandbox-tmp",
  runtimeDirs: ["/Users/u/.nvm"],
  gitPaths: [],
  ownRoots: [base],
  dataFiles: [base + "/.sqlite/aperio.db"],
  secretPatterns: ["**/.env", "**/id_rsa"],
  exists: () => true,
};
const paths = (list) => list.map((e) => (typeof e === "string" ? e : e.path));

describe("dropHarmlessViolations", () => {
  test("drops the macOS system-info noise and keeps real blocks", () => {
    const text = "err\n<sandbox_violations>\nbash(1) deny(1) sysctl-read kern.iossupportversion\nnode(2) deny(1) system-info vfs.disk-space\nnode(2) deny(1) file-read-data /Users/u/x\n</sandbox_violations>";
    assert.equal(dropHarmlessViolations(text), "err\n<sandbox_violations>\nnode(2) deny(1) file-read-data /Users/u/x\n</sandbox_violations>");
  });

  test("removes the whole block when only noise is left", () => {
    assert.equal(dropHarmlessViolations("<sandbox_violations>\ngit(3) deny(1) system-info vfs.disk-space\n</sandbox_violations>"), "");
    assert.equal(dropHarmlessViolations("plain error"), "plain error");
  });
});

describe("git in the sandbox", () => {
  test("reads the global git ignore and attributes files when they exist", macAndLinux, () => {
    const p = sandboxPolicy({ ...input, exists: (file) => file.endsWith("/.config/git/ignore") });
    assert.ok(p.allowRead.includes("/Users/u/.config/git/ignore"));
    assert.ok(!p.allowRead.includes("/Users/u/.config/git/attributes"));
    assert.ok(!p.allowRead.includes("/Users/u/.gitconfig"));
  });

  test("gives git only the user's name and email", () => {
    resetGitIdentity();
    const asked = [];
    const values = { "user.name": "Ada", "user.email": "ada@example.com" };
    const env = gitIdentity((key) => { asked.push(key); return { status: 0, stdout: values[key] + "\n" }; });
    assert.deepEqual(asked, ["user.name", "user.email"]);
    assert.deepEqual(env, { GIT_AUTHOR_NAME: "Ada", GIT_COMMITTER_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_EMAIL: "ada@example.com" });
    resetGitIdentity();
  });

  test("sets nothing when the user has no git identity", () => {
    resetGitIdentity();
    assert.deepEqual(gitIdentity(() => ({ status: 1, stdout: "" })), {});
    resetGitIdentity();
  });
});

describe("carveDeny", macAndLinux, () => {
  const tree = { "/d": ["a", "b"], "/d/a": ["x", "y"] };
  const listDir = (dir) => { if (!tree[dir]) throw new Error("ENOTDIR"); return tree[dir]; };

  test("denies the whole folder when nothing inside is kept", () => {
    assert.deepEqual(carveDeny("/d", ["/other"], listDir), ["/d"]);
  });

  test("denies only the parts around a kept path", () => {
    assert.deepEqual(carveDeny("/d", ["/d/a/x"], listDir), ["/d/a/y", "/d/b"]);
  });

  test("denies nothing when the folder itself is kept", () => {
    assert.deepEqual(carveDeny("/d", ["/d"], listDir), []);
  });

  test("a path that only starts with the same letters is not inside", () => {
    assert.deepEqual(carveDeny("/d", ["/dx"], listDir), ["/d"]);
  });

  test("denies the whole folder when it cannot be listed", () => {
    assert.deepEqual(carveDeny("/d/b", ["/d/b/z"], listDir), ["/d/b"]);
  });
});

describe("sandboxPolicy", macAndLinux, () => {
  test("hides the home folder and Aperio's own data", () => {
    const p = sandboxPolicy(input);
    assert.ok(p.denyRead.includes("/Users/u"));
    assert.ok(p.denyRead.includes(base + "/var"));
  });

  test("hides Aperio's own folder, also when it is outside the home folder", () => {
    const p = sandboxPolicy({ ...input, base: "/opt/aperio", ownRoots: ["/opt/aperio", "/srv/aperio-data"], readRoots: ["/Users/u/Docs"] });
    for (const dir of ["/opt/aperio", "/opt/aperio/var", "/srv/aperio-data", "/srv/aperio-data/var"]) assert.ok(p.denyRead.includes(dir), dir);
  });

  test("hides the database, its side files and the default data folder, also in an allowed folder", () => {
    const p = sandboxPolicy({ ...input, dataFiles: ["/Users/u/Docs/my.db"] });
    for (const path of ["/Users/u/Docs/my.db*", base + "/.sqlite"]) assert.ok(p.denyRead.includes(path), path);
  });

  test("never lets a script change the database", () => {
    const dataFiles = ["/Users/u/Docs/my.db"];
    assert.ok(sandboxPolicy({ ...input, dataFiles }).denyWrite.includes("/Users/u/Docs/my.db*"));
    const listDir = (dir) => { if (dir !== "/Users/u/Docs") throw new Error("ENOTDIR"); return ["my.db", "my.db-wal", "other.db"]; };
    assert.deepEqual(paths(sandboxPolicy({ ...input, platform: "linux", dataFiles, listDir }).denyWrite), ["/Users/u/Docs/my.db", "/Users/u/Docs/my.db-wal"]);
  });

  test("does not hide Aperio's folder when the user allowed it, because that would also lock the workspace on Linux", () => {
    const p = sandboxPolicy({ ...input, base: "/opt/aperio", ownRoots: ["/opt/aperio"], readRoots: ["/opt/aperio"] });
    assert.ok(!p.denyRead.includes("/opt/aperio"));
    for (const path of ["/opt/aperio/.sqlite", "/opt/aperio/var", "/opt/aperio/**/.env"]) assert.ok(p.denyRead.includes(path), path);
  });

  test("a whole disk is never hidden as Aperio's own folder", () => {
    assert.ok(!sandboxPolicy({ ...input, base: "/", ownRoots: ["/", base] }).denyRead.includes("/"));
  });

  test("keeps the workspace and the Python packages readable inside Aperio's data folder", () => {
    const tree = { [base + "/var"]: ["db", "logs", "scratch", "venv", "keys.json"], [base + "/var/scratch"]: ["s1", ".sandbox-tmp"] };
    const listDir = (dir) => { if (!tree[dir]) throw new Error("ENOTDIR"); return tree[dir]; };
    const p = sandboxPolicy({ ...input, runtimeDirs: [base + "/var/venv"], listDir });
    for (const hidden of ["db", "logs", "keys.json"]) assert.ok(p.denyRead.includes(base + "/var/" + hidden), hidden);
    for (const open of ["/var", "/var/scratch", "/var/venv", "/var/scratch/s1"]) assert.ok(!p.denyRead.includes(base + open), open);
  });

  test("Linux: hides Aperio's data folder as a whole, so the workspace in it is mounted again as writable", () => {
    const p = sandboxPolicy({ ...input, platform: "linux" });
    assert.ok(p.denyRead.includes(base + "/var"));
    const nested = sandboxPolicy({ ...input, platform: "linux", listDir: () => ["db", "scratch"] });
    assert.ok(nested.denyRead.includes(base + "/var"));
    assert.ok(nested.allowWrite.includes(base + "/var/scratch"));
  });

  test("hides secret files inside every allowed folder", () => {
    const p = sandboxPolicy(input);
    for (const root of [base, "/Users/u/Docs", base + "/var/scratch"]) {
      assert.ok(p.denyRead.includes(root + "/**/.env"), root);
      assert.ok(p.denyRead.includes(root + "/**/id_rsa"), root);
    }
  });

  test("hides well-known secret folders in the home folder", () => {
    const p = sandboxPolicy(input);
    for (const dir of [".ssh", ".aws", ".gnupg", ".config/gh", ".kube", ".docker", ".aperio"]) {
      assert.ok(p.denyRead.includes("/Users/u/" + dir), dir);
    }
  });

  test("opens the allowed folders, the workspace, the temp folder and the runtimes for reading", () => {
    const p = sandboxPolicy(input);
    for (const dir of [base, "/Users/u/Docs", base + "/var/scratch", input.tmpDir, "/Users/u/.nvm"]) {
      assert.ok(p.allowRead.includes(dir), dir);
    }
  });

  test("writes only in the writable folders and the temp folder", () => {
    const p = sandboxPolicy(input);
    assert.deepEqual(p.allowWrite.sort(), [base + "/var/scratch", input.tmpDir, "/Users/u/Docs"].sort());
  });

  test("macOS: hides external drives and opens the system text settings", () => {
    const p = sandboxPolicy(input);
    assert.ok(p.denyRead.includes("/Volumes"));
    assert.ok(p.allowRead.includes("/Users/u/.CFUserTextEncoding"));
  });

  test("Linux: blocks writes to the git paths found in the allowed folders", () => {
    const p = sandboxPolicy({ ...input, platform: "linux", gitPaths: ["/Users/u/Docs/repo/.git/hooks", "/Users/u/Docs/repo/.git/config"] });
    assert.ok(paths(p.denyWrite).includes("/Users/u/Docs/repo/.git/hooks"));
    assert.ok(paths(p.denyWrite).includes("/Users/u/Docs/repo/.git/config"));
  });

  test("macOS: blocks git hooks and config anywhere in every writable folder, also for repos made later", () => {
    const p = sandboxPolicy({ ...input, platform: "darwin" });
    for (const root of input.writeRoots) {
      assert.ok(p.denyWrite.includes(root + "/**/.git/config"), root);
      assert.ok(p.denyWrite.includes(root + "/**/.git/hooks"), root);
    }
  });

  test("macOS: blocks the .git entry and every file that can point git to other settings", () => {
    const denied = sandboxPolicy({ ...input, platform: "darwin" }).denyWrite;
    for (const root of input.writeRoots) {
      for (const name of ["", "/config.worktree", "/commondir", "/worktrees/*/commondir", "/worktrees/*/config.worktree", "/modules/**/config", "/modules/**/hooks", "/modules/**/commondir"]) {
        assert.ok(denied.includes(`${root}/**/.git${name}`), `${root} ${name}`);
      }
    }
    for (const path of gitWriteDenies(input.writeRoots)) assert.ok(denied.includes(path), path);
  });

  test("macOS: the rule for .git covers the entry itself, so git can still commit", () => {
    const profile = String.raw`(deny file-write* (regex "^/w/(.*/)?\\.git(/.*)?$") (regex "^/w/(.*/)?\\.git/hooks(/.*)?$") (regex "^/w/(.*/)?\\.env(/.*)?$"))`;
    assert.equal(guardGitEntryOnly(profile), String.raw`(deny file-write* (regex "^/w/(.*/)?\\.git$") (regex "^/w/(.*/)?\\.git/hooks(/.*)?$") (regex "^/w/(.*/)?\\.env(/.*)?$"))`);
  });

  test("Linux: no macOS-only folders", () => {
    const p = sandboxPolicy({ ...input, platform: "linux", home: "/home/u" });
    assert.ok(!p.denyRead.includes("/Volumes"));
    assert.ok(!p.allowRead.some((dir) => dir.includes(".CFUserTextEncoding")));
  });

  test("does not list a folder twice", () => {
    const p = sandboxPolicy({ ...input, readRoots: [base, base], writeRoots: ["/Users/u/Docs", "/Users/u/Docs"] });
    assert.equal(new Set(p.allowRead).size, p.allowRead.length);
    assert.equal(new Set(p.allowWrite).size, p.allowWrite.length);
  });
});

describe("the shell in a container", () => {
  const container = { platform: "linux", container: true };

  test("is offered by default, because each command asks first", () => {
    withEnv("APERIO_ENABLE_SHELL", undefined, () => {
      assert.equal(shellOffered({ ...container, mode: "auto" }), true);
      assert.equal(shellOffered({ ...container, mode: "off" }), false, "no sandbox and no question: no shell");
      assert.equal(shellOffered({ platform: "win32", container: false, mode: "auto" }), false);
    });
    withEnv("APERIO_ENABLE_SHELL", "off", () => assert.equal(shellOffered({ ...container, mode: "auto" }), false));
  });
});

describe("askBeforeRun", () => {
  test("asks only where the sandbox cannot exist and the user did not turn it off", () => {
    assert.equal(askBeforeRun({ mode: "auto", platform: "win32", container: false }), true);
    assert.equal(askBeforeRun({ mode: "auto", platform: "linux", container: true }), true);
    assert.equal(askBeforeRun({ mode: "auto", platform: "darwin", container: false }), false);
    assert.equal(askBeforeRun({ mode: "auto", platform: "linux", container: false }), false);
    assert.equal(askBeforeRun({ mode: "off", platform: "win32", container: false }), false);
    assert.equal(askBeforeRun({ mode: "on", platform: "win32", container: false }), false);
  });
});

describe("shellSetting", () => {
  test("reads auto, on and off, and the old 1 and 0", () => {
    for (const [raw, want] of [["", "auto"], ["auto", "auto"], ["on", "on"], ["1", "on"], ["true", "on"], ["off", "off"], ["0", "off"], ["false", "off"]]) {
      assert.equal(shellSetting(raw), want, raw);
    }
  });
});

describe("sandboxWanted", () => {
  test("off is off everywhere", () => {
    assert.equal(sandboxWanted({ mode: "off", platform: "darwin", container: false }), false);
  });

  test("on is on everywhere, so a missing sandbox fails closed", () => {
    assert.equal(sandboxWanted({ mode: "on", platform: "win32", container: true }), true);
  });

  test("auto is on for macOS and Linux outside a container", () => {
    assert.equal(sandboxWanted({ mode: "auto", platform: "darwin", container: false }), true);
    assert.equal(sandboxWanted({ mode: "auto", platform: "linux", container: false }), true);
  });

  test("auto is off in a container and on Windows", () => {
    assert.equal(sandboxWanted({ mode: "auto", platform: "linux", container: true }), false);
    assert.equal(sandboxWanted({ mode: "auto", platform: "win32", container: false }), false);
  });
});

describe("quoteArgv", () => {
  test("quotes every argument for a POSIX shell", () => {
    assert.equal(quoteArgv(["node", "a b.js", "it's", "$HOME", "`x`"]), "'node' 'a b.js' 'it'\\''s' '$HOME' '`x`'");
  });
});
