import "#require-box";
import { test, describe, after, mock } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, realpathSync,
  rmSync, existsSync, unlinkSync, renameSync,
} from "node:fs";
import logger from "../../../lib/helpers/logger.js";
import { grepFilesHandler } from "../../../mcp/tools/files/read.js";
import {
  gatedRead, gatedWrite, runWithPaths, setAllowlist, getUserPaths,
  isReadPathAllowed, isWritePathAllowed, isScriptPathAllowed,
} from "../../../lib/routes/paths.js";

const roots = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function sandbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-gate-")));
  roots.push(root);
  const allowed = join(root, "allowed");
  const outside = join(root, "outside");
  mkdirSync(allowed);
  mkdirSync(outside);
  writeFileSync(join(allowed, "f.txt"), "inside");
  writeFileSync(join(outside, "secret.txt"), "OUTSIDE-SECRET");
  return { root, allowed, outside };
}

const within = (allowed, fn) => runWithPaths([allowed].flat(), [allowed].flat(), null, fn);

function link(t, target, at) {
  try { symlinkSync(target, at); return true; } catch (err) {
    if (err.code === "EPERM") { t.skip("symlinks not permitted on this host"); return false; }
    throw err;
  }
}

describe("allow", () => {
  test("reads a normal file inside", async () => {
    const { allowed } = sandbox();
    const r = await within(allowed, () => gatedRead(join(allowed, "f.txt")));
    assert.equal(r.ok, true, r.message);
    assert.equal(r.text, "inside");
    assert.equal(r.realPath, join(allowed, "f.txt"));
  });

  test("create and overwrite inside write the exact bytes", async () => {
    const { allowed } = sandbox();
    const c = await within(allowed, () => gatedWrite(join(allowed, "new.txt"), "héllo", { mode: "create" }));
    assert.equal(c.ok, true, c.message);
    assert.equal(c.created, true);
    assert.equal(readFileSync(join(allowed, "new.txt"), "utf8"), "héllo");
    const o = await within(allowed, () => gatedWrite(join(allowed, "f.txt"), "x", { mode: "overwrite" }));
    assert.equal(o.ok, true, o.message);
    assert.equal(o.created, false);
    assert.equal(readFileSync(join(allowed, "f.txt"), "utf8"), "x");
  });

  test("append adds to the end", async () => {
    const { allowed } = sandbox();
    const a = await within(allowed, () => gatedWrite(join(allowed, "f.txt"), "+more", { mode: "append" }));
    assert.equal(a.ok, true, a.message);
    assert.equal(readFileSync(join(allowed, "f.txt"), "utf8"), "inside+more");
  });

  test("create with createDirs makes the missing folders inside", async () => {
    const { allowed } = sandbox();
    const w = await within(allowed, () => gatedWrite(join(allowed, "a", "b", "c.txt"), "x", { mode: "create", createDirs: true }));
    assert.equal(w.ok, true, w.message);
    assert.equal(readFileSync(join(allowed, "a", "b", "c.txt"), "utf8"), "x");
  });
});

describe("deny", () => {
  test(".. escape", async () => {
    const { allowed } = sandbox();
    const r = await within(allowed, () => gatedRead(join(allowed, "..", "outside", "secret.txt")));
    assert.equal(r.ok, false);
    assert.equal(r.code, "E_NOT_ALLOWED");
    assert.equal(r.text, undefined);
  });

  test("absolute path outside, and the message lists the allowed folders", async () => {
    const { allowed, outside } = sandbox();
    const r = await within(allowed, () => gatedRead(join(outside, "secret.txt")));
    assert.equal(r.code, "E_NOT_ALLOWED");
    assert.ok(r.message.includes(allowed), r.message);
  });

  test("sibling folder that shares the prefix", async () => {
    const { root, allowed } = sandbox();
    mkdirSync(join(root, "allowed-evil"));
    writeFileSync(join(root, "allowed-evil", "x.txt"), "evil");
    const r = await within(allowed, () => gatedRead(join(root, "allowed-evil", "x.txt")));
    assert.equal(r.code, "E_NOT_ALLOWED");
  });

  test("symlink inside pointing outside", async (t) => {
    const { allowed, outside } = sandbox();
    if (!link(t, join(outside, "secret.txt"), join(allowed, "link.txt"))) return;
    const r = await within(allowed, () => gatedRead(join(allowed, "link.txt")));
    assert.equal(r.code, "E_NOT_ALLOWED");
    assert.equal(r.text, undefined);
  });

  test("symlinked parent folder pointing outside — read, create and createDirs", async (t) => {
    const { allowed, outside } = sandbox();
    if (!link(t, outside, join(allowed, "dir"))) return;
    assert.equal((await within(allowed, () => gatedRead(join(allowed, "dir", "secret.txt")))).code, "E_NOT_ALLOWED");
    const w = await within(allowed, () => gatedWrite(join(allowed, "dir", "new.txt"), "x", { mode: "create" }));
    assert.equal(w.code, "E_NOT_ALLOWED");
    const d = await within(allowed, () => gatedWrite(join(allowed, "dir", "sub", "new.txt"), "x", { mode: "create", createDirs: true }));
    assert.equal(d.code, "E_NOT_ALLOWED");
    assert.equal(existsSync(join(outside, "new.txt")), false);
    assert.equal(existsSync(join(outside, "sub")), false);
  });

  test("null byte: E_BAD_PATH and the file is never opened", async () => {
    const { allowed } = sandbox();
    let opened = false;
    const hooks = { beforeOpen: () => { opened = true; }, afterOpen: () => { opened = true; } };
    const r = await within(allowed, () => gatedRead(join(allowed, "f.txt\0.png"), { hooks }));
    assert.equal(r.code, "E_BAD_PATH");
    const w = await within(allowed, () => gatedWrite(join(allowed, "a\0.txt"), "x", { mode: "create", hooks }));
    assert.equal(w.code, "E_BAD_PATH");
    assert.equal(opened, false);
    assert.equal(await within(allowed, () => isReadPathAllowed(join(allowed, "f.txt\0.png"))), false);
    assert.equal(await within(allowed, () => isWritePathAllowed(join(allowed, "a\0.txt"))), false);
  });

  test("bad input: empty, non-string, device prefix", async () => {
    const { allowed } = sandbox();
    for (const p of ["", 42, null, "\\\\?\\C:\\x.txt", "\\\\.\\PhysicalDrive0"]) {
      assert.equal((await within(allowed, () => gatedRead(p))).code, "E_BAD_PATH", String(p));
    }
  });
});

describe("deny swap between check and use", () => {
  function swapHooks(allowed, target, seen) {
    const f = join(allowed, "f.txt");
    return {
      beforeOpen: () => { unlinkSync(f); symlinkSync(target, f); },
      afterOpen: (fh) => { seen.fh = fh; unlinkSync(f); writeFileSync(join(allowed, "tmp"), "inside"); renameSync(join(allowed, "tmp"), f); },
    };
  }

  test("read: E_SWAPPED, no outside bytes, handle closed", async (t) => {
    const { allowed, outside } = sandbox();
    if (!link(t, join(outside, "secret.txt"), join(allowed, "probe"))) return;
    const seen = {};
    const r = await within(allowed, () => gatedRead(join(allowed, "f.txt"), { hooks: swapHooks(allowed, join(outside, "secret.txt"), seen) }));
    assert.equal(r.ok, false);
    assert.equal(r.code, "E_SWAPPED");
    assert.doesNotMatch(JSON.stringify(r), /OUTSIDE-SECRET/);
    assert.equal(seen.fh.fd, -1, "handle closed");
  });

  test("overwrite: E_SWAPPED, the outside file is unchanged byte for byte", async (t) => {
    const { allowed, outside } = sandbox();
    if (!link(t, join(outside, "secret.txt"), join(allowed, "probe"))) return;
    const before = readFileSync(join(outside, "secret.txt"));
    const seen = {};
    const w = await within(allowed, () => gatedWrite(join(allowed, "f.txt"), "PWNED", {
      mode: "overwrite", hooks: swapHooks(allowed, join(outside, "secret.txt"), seen),
    }));
    assert.equal(w.code, "E_SWAPPED");
    assert.deepEqual(readFileSync(join(outside, "secret.txt")), before);
    assert.equal(seen.fh.fd, -1, "handle closed");
  });

  test("append: E_SWAPPED, the outside file is unchanged", async (t) => {
    const { allowed, outside } = sandbox();
    if (!link(t, join(outside, "secret.txt"), join(allowed, "probe"))) return;
    const seen = {};
    const w = await within(allowed, () => gatedWrite(join(allowed, "f.txt"), "PWNED", {
      mode: "append", hooks: swapHooks(allowed, join(outside, "secret.txt"), seen),
    }));
    assert.equal(w.code, "E_SWAPPED");
    assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "OUTSIDE-SECRET");
  });
});

describe("secret deny-list", () => {
  for (const name of [".env", ".env.example", "id_rsa", "x.pem"]) {
    test(`${name} is refused for read and write`, async () => {
      const { allowed } = sandbox();
      writeFileSync(join(allowed, name), "KEY=1");
      assert.equal((await within(allowed, () => gatedRead(join(allowed, name)))).code, "E_SECRET");
      assert.equal((await within(allowed, () => gatedWrite(join(allowed, name), "x", { mode: "overwrite" }))).code, "E_SECRET");
      assert.equal(readFileSync(join(allowed, name), "utf8"), "KEY=1");
    });
  }

  for (const [folder, name] of [[".kube", "config"], [".docker", "config.json"]]) {
    test(`${folder}/${name} is refused, however the path is spelled`, async (t) => {
      const { allowed } = sandbox();
      mkdirSync(join(allowed, folder));
      writeFileSync(join(allowed, folder, name), "token: needle");
      writeFileSync(join(allowed, name), "harmless");
      const spellings = ["", "./", "../" + folder + "/"].map((dots) => `${allowed}/${folder}/${dots}${name}`);
      if (link(t, join(allowed, folder), join(allowed, "linked"))) spellings.push(join(allowed, "linked", name));
      await within(allowed, async () => {
        for (const path of spellings) {
          assert.equal((await gatedRead(path)).code, "E_SECRET", path);
          assert.equal((await gatedWrite(path, "x", { mode: "overwrite" })).code, "E_SECRET", path);
          assert.match((await grepFilesHandler({ path, pattern: "needle" })).content[0].text, /No matches/, path);
        }
        assert.equal((await gatedRead(join(allowed, name))).ok, true);
      });
      assert.equal(readFileSync(join(allowed, folder, name), "utf8"), "token: needle");
    });
  }

  test("notes.txt linked to .env is refused (real name checked)", async (t) => {
    const { allowed } = sandbox();
    writeFileSync(join(allowed, ".env"), "KEY=1");
    if (!link(t, join(allowed, ".env"), join(allowed, "notes.txt"))) return;
    assert.equal((await within(allowed, () => gatedRead(join(allowed, "notes.txt")))).code, "E_SECRET");
    assert.equal((await within(allowed, () => gatedWrite(join(allowed, "notes.txt"), "x", { mode: "overwrite" }))).code, "E_SECRET");
    assert.equal(readFileSync(join(allowed, ".env"), "utf8"), "KEY=1");
  });
});

describe("limits and file kinds", () => {
  test("read over the cap: E_TOO_LARGE, handle closed", async () => {
    const { allowed } = sandbox();
    writeFileSync(join(allowed, "big.txt"), "x".repeat(11));
    const seen = {};
    const r = await within(allowed, () => gatedRead(join(allowed, "big.txt"), { maxBytes: 10, hooks: { afterOpen: (fh) => { seen.fh = fh; } } }));
    assert.equal(r.code, "E_TOO_LARGE");
    assert.equal(seen.fh.fd, -1);
  });

  test("read at the cap is fine; the ok path closes the handle too", async () => {
    const { allowed } = sandbox();
    writeFileSync(join(allowed, "ten.txt"), "x".repeat(10));
    const seen = {};
    const r = await within(allowed, () => gatedRead(join(allowed, "ten.txt"), { maxBytes: 10, hooks: { afterOpen: (fh) => { seen.fh = fh; } } }));
    assert.equal(r.ok, true, r.message);
    assert.equal(seen.fh.fd, -1);
  });

  test("a folder is E_NOT_FILE", async () => {
    const { allowed } = sandbox();
    mkdirSync(join(allowed, "sub"));
    assert.equal((await within(allowed, () => gatedRead(join(allowed, "sub")))).code, "E_NOT_FILE");
  });

  test("a FIFO is E_NOT_FILE and the call returns (no hang)", { skip: process.platform === "win32", timeout: 5000 }, async () => {
    const { allowed } = sandbox();
    execFileSync("mkfifo", [join(allowed, "pipe")]);
    assert.equal((await within(allowed, () => gatedRead(join(allowed, "pipe")))).code, "E_NOT_FILE");
    assert.equal((await within(allowed, () => gatedWrite(join(allowed, "pipe"), "x", { mode: "overwrite" }))).code, "E_NOT_FILE");
  });

  test("missing file: E_NOT_FOUND (read, overwrite, append)", async () => {
    const { allowed } = sandbox();
    assert.equal((await within(allowed, () => gatedRead(join(allowed, "nope.txt")))).code, "E_NOT_FOUND");
    assert.equal((await within(allowed, () => gatedWrite(join(allowed, "nope.txt"), "x", { mode: "overwrite" }))).code, "E_NOT_FOUND");
    assert.equal((await within(allowed, () => gatedWrite(join(allowed, "nope.txt"), "x", { mode: "append" }))).code, "E_NOT_FOUND");
  });

  test("create: existing file is E_EXISTS and unchanged; missing parent is E_NOT_FOUND and no folder is made", async () => {
    const { allowed } = sandbox();
    assert.equal((await within(allowed, () => gatedWrite(join(allowed, "f.txt"), "x", { mode: "create" }))).code, "E_EXISTS");
    assert.equal(readFileSync(join(allowed, "f.txt"), "utf8"), "inside");
    assert.equal((await within(allowed, () => gatedWrite(join(allowed, "no", "dir", "a.txt"), "x", { mode: "create" }))).code, "E_NOT_FOUND");
    assert.equal(existsSync(join(allowed, "no")), false);
  });
});

describe("the allowed list is read per call", () => {
  test("an empty allowed list fails closed", async () => {
    const { allowed } = sandbox();
    const r = await runWithPaths([], [], null, () => gatedRead(join(allowed, "f.txt")));
    assert.equal(r.code, "E_NO_ALLOWED_DIRS");
  });

  test("a changed list is used by the next call", async () => {
    const a = sandbox();
    const b = sandbox();
    const f = join(a.allowed, "f.txt");
    assert.equal((await within(a.allowed, () => gatedRead(f))).ok, true);
    assert.equal((await within(b.allowed, () => gatedRead(f))).code, "E_NOT_ALLOWED");
  });

  test("a missing allowed folder is skipped; the next one still works", async () => {
    const { root, allowed } = sandbox();
    const r = await within([join(root, "gone"), allowed], () => gatedRead(join(allowed, "f.txt")));
    assert.equal(r.ok, true, r.message);
  });

  test("a deny is logged at warn with the code, never the content", async () => {
    const { allowed, outside } = sandbox();
    const lines = [];
    const warn = mock.method(logger, "warn", (msg) => { lines.push(String(msg)); });
    try {
      await within(allowed, () => gatedRead(join(outside, "secret.txt")));
    } finally {
      warn.mock.restore();
    }
    assert.ok(lines.some((l) => l.includes("E_NOT_ALLOWED")), lines.join("\n"));
    assert.ok(lines.every((l) => !l.includes("OUTSIDE-SECRET")));
  });

  test("the env seed is read when it is used, not when the module loads", () => {
    const probe = `
      const paths = await import(${JSON.stringify(new URL("../../../lib/routes/paths.js", import.meta.url).href)});
      process.env.APERIO_ALLOWED_PATHS = "/tmp/after-import-marker";
      console.log(paths.getUserPaths().some(p => p.includes("after-import-marker")) ? "PER-CALL" : "FROZEN");
    `;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", probe], {
      encoding: "utf8", env: { ...process.env, APERIO_ALLOWED_PATHS: "/tmp/before-import-marker" },
    });
    assert.equal(out.trim().split("\n").at(-1), "PER-CALL");
  });
});

describe("aperio/ is readable, never writable by the model (#611 scope update)", () => {
  function app(t) {
    const { root, allowed } = sandbox();
    const base = join(root, "aperio");
    mkdirSync(join(base, "lib"), { recursive: true });
    mkdirSync(join(base, "var", "scratch"), { recursive: true });
    mkdirSync(join(base, "skills", "pdf", "scripts"), { recursive: true });
    mkdirSync(join(base, "scripts"), { recursive: true });
    writeFileSync(join(base, "lib", "code.js"), "export const x = 1;");
    mock.method(process, "cwd", () => base);
    const prior = [...getUserPaths()];
    t.after(async () => { await setAllowlist(prior, "test"); mock.restoreAll(); });
    return { root, allowed, base };
  }

  test("removing aperio/ from the list keeps it readable", async (t) => {
    const { allowed, base } = app(t);
    await setAllowlist([allowed], "test");
    assert.equal(await isReadPathAllowed(join(base, "lib", "code.js")), true);
    const r = await gatedRead(join(base, "lib", "code.js"));
    assert.equal(r.ok, true, r.message);
  });

  test("a model write or edit under aperio/lib is refused", async (t) => {
    const { base } = app(t);
    await setAllowlist([base], "test");
    assert.equal(await isWritePathAllowed(join(base, "lib", "code.js")), false);
    assert.equal((await gatedWrite(join(base, "lib", "code.js"), "PWNED", { mode: "overwrite" })).code, "E_NOT_ALLOWED");
    assert.equal((await gatedWrite(join(base, "lib", "new.js"), "x", { mode: "create" })).code, "E_NOT_ALLOWED");
    assert.equal(readFileSync(join(base, "lib", "code.js"), "utf8"), "export const x = 1;");
    assert.equal(existsSync(join(base, "lib", "new.js")), false);
  });

  test("a write under aperio/var/scratch works", async (t) => {
    const { base } = app(t);
    assert.equal(await isWritePathAllowed(join(base, "var", "scratch", "s1", "out.txt")), true);
    const w = await gatedWrite(join(base, "var", "scratch", "out.txt"), "ok", { mode: "create" });
    assert.equal(w.ok, true, w.message);
  });

  test("a parent folder on the list does not make aperio/ writable", async (t) => {
    const { root, base } = app(t);
    await setAllowlist([root], "test");
    assert.equal(await isWritePathAllowed(join(base, "lib", "code.js")), false);
    assert.equal(await isWritePathAllowed(join(root, "outside", "notes.txt")), true);
  });

  test("a symlink into aperio/ cannot be written through", async (t) => {
    const { root, base } = app(t);
    await setAllowlist([root], "test");
    if (!link(t, join(base, "lib", "code.js"), join(root, "outside", "code-link.js"))) return;
    assert.equal(await isWritePathAllowed(join(root, "outside", "code-link.js")), false);
    assert.equal((await gatedWrite(join(root, "outside", "code-link.js"), "PWNED", { mode: "overwrite" })).code, "E_NOT_ALLOWED");
    assert.equal(readFileSync(join(base, "lib", "code.js"), "utf8"), "export const x = 1;");
  });

  test("a swap into aperio/ after the check is caught by the proof", async (t) => {
    const { root, base } = app(t);
    await setAllowlist([root], "test");
    const f = join(root, "outside", "f.txt");
    writeFileSync(f, "user file");
    const hooks = {
      beforeOpen: () => { unlinkSync(f); symlinkSync(join(base, "lib", "code.js"), f); },
      afterOpen: () => { unlinkSync(f); writeFileSync(f, "user file"); },
    };
    const w = await gatedWrite(f, "PWNED", { mode: "overwrite", hooks });
    assert.equal(w.code, "E_SWAPPED");
    assert.equal(readFileSync(join(base, "lib", "code.js"), "utf8"), "export const x = 1;");
  });

  test("scripts: bundled skill helpers and writable folders run, other aperio/ scripts do not", async (t) => {
    const { allowed, base } = app(t);
    await setAllowlist([allowed], "test");
    assert.equal(await isScriptPathAllowed(join(base, "skills", "pdf", "scripts", "check.js")), true);
    assert.equal(await isScriptPathAllowed(join(base, "var", "scratch", "build.js")), true);
    assert.equal(await isScriptPathAllowed(join(allowed, "build.js")), true);
    assert.equal(await isScriptPathAllowed(join(base, "scripts", "db-reset.js")), false);
    assert.equal(await isScriptPathAllowed(join(base, "lib", "code.js")), false);
  });
});
