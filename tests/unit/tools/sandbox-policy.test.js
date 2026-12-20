import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { sandboxPolicy, sandboxWanted, quoteArgv } from "../../../mcp/tools/shell/sandbox.js";

const base = "/Users/u/aperio";
const input = {
  platform: "darwin",
  home: "/Users/u",
  base,
  readRoots: [base, "/Users/u/Docs"],
  writeRoots: [base + "/var/scratch", "/Users/u/Docs"],
  tmpDir: base + "/var/scratch/.sandbox-tmp",
  runtimeDirs: ["/Users/u/.nvm"],
  gitDirs: [],
  secretPatterns: ["**/.env", "**/id_rsa"],
};
const paths = (list) => list.map((e) => (typeof e === "string" ? e : e.path));

describe("sandboxPolicy", () => {
  test("hides the home folder and Aperio's own data", () => {
    const p = sandboxPolicy(input);
    assert.ok(p.denyRead.includes("/Users/u"));
    assert.ok(p.denyRead.includes(base + "/var"));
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
    for (const dir of [".ssh", ".aws", ".gnupg", ".config/gh", ".kube", ".docker"]) {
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

  test("blocks writes to git hooks and config of repos in the allowed folders", () => {
    for (const platform of ["darwin", "linux"]) {
      const p = sandboxPolicy({ ...input, platform, gitDirs: ["/Users/u/Docs/repo/.git"] });
      assert.ok(paths(p.denyWrite).includes("/Users/u/Docs/repo/.git/hooks"), platform);
      assert.ok(paths(p.denyWrite).includes("/Users/u/Docs/repo/.git/config"), platform);
    }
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
