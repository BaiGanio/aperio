import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSandboxAsk, sandboxAskTrailer } from "../../../lib/helpers/sandboxAsk.js";

const { setAllowlist, getUserPaths } = await import("../../../lib/routes/paths.js");
const { blockedPaths, askablePaths, folderToOffer, decideSandboxAsk } = await import("../../../mcp/tools/shell/sandboxAsk.js");

const report = (lines) => `out\n<sandbox_violations>\n${lines.join("\n")}\n</sandbox_violations>`;

describe("sandbox ask trailer", () => {
  test("round-trips the token, paths and folder, and strips itself from the output", () => {
    const text = "hello" + sandboxAskTrailer({ token: "sbx_0123456789ab", paths: [{ path: "/x/a", write: true }], folder: "/x" });
    const ask = readSandboxAsk(text);
    assert.equal(ask.token, "sbx_0123456789ab");
    assert.deepEqual(ask.paths, [{ path: "/x/a", write: true }]);
    assert.equal(ask.folder, "/x");
    assert.equal(ask.output, "hello");
  });

  test("a run ask has no paths and carries what would run", () => {
    const ask = readSandboxAsk("x" + sandboxAskTrailer({ token: "sbx_0123456789ab", paths: [], folder: null, kind: "run", target: "node a.js" }));
    assert.equal(ask.kind, "run");
    assert.equal(ask.target, "node a.js");
  });

  test("ignores a marker that is not the last line, or a bad token", () => {
    const good = sandboxAskTrailer({ token: "sbx_0123456789ab", paths: [{ path: "/x/a", write: false }], folder: null });
    assert.equal(readSandboxAsk(good + "\nmore"), null);
    assert.equal(readSandboxAsk(good.replace(/sbx_0123456789ab/g, "sbx_zz")), null);
    assert.equal(readSandboxAsk("no marker"), null);
  });
});

describe("blockedPaths", () => {
  test("reads file reads and writes, and skips other kinds of blocks", () => {
    const found = blockedPaths(report([
      "bash(1) deny(1) sysctl-read kern.iossupportversion",
      "node(2) deny(1) file-read-data /Users/u/Downloads/a b.txt",
      "node(2) deny(1) file-read-metadata /Users/u",
      "node(2) deny(1) file-write-create /Users/u/Desktop/out.pdf",
      "node(2) deny(1) file-write-unlink /Users/u/Desktop/old.pdf",
    ]));
    assert.deepEqual(found, [
      { path: "/Users/u/Downloads/a b.txt", write: false },
      { path: "/Users/u/Desktop/out.pdf", write: true },
    ]);
  });
});

describe("askablePaths and folderToOffer", () => {
  let root;
  let saved;
  before(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-ask-")));
    mkdirSync(join(root, "allowed"), { recursive: true });
    saved = getUserPaths();
    await setAllowlist([join(root, "allowed")], "ask-test");
  });
  after(async () => {
    await setAllowlist(saved, "ask-test");
    rmSync(root, { recursive: true, force: true });
  });

  test("never asks for secrets, git internals, Aperio data, home secret folders or allowed paths", async () => {
    const home = "/Users/u";
    const base = "/apps/aperio";
    const found = [
      { path: "/Users/u/Downloads/.env", write: false },
      { path: "/Users/u/Downloads/id_rsa", write: false },
      { path: "/Users/u/repo/.git/config", write: true },
      { path: "/apps/aperio/var/db.sqlite", write: false },
      { path: "/Users/u/.ssh/config", write: false },
      { path: join(root, "allowed", "x.txt"), write: false },
      { path: "/Users/u/Downloads/sales.xlsx", write: false },
    ];
    assert.deepEqual(await askablePaths(found, { home, base }), [{ path: "/Users/u/Downloads/sales.xlsx", write: false }]);
  });

  test("offers the file's folder, but never home, a top folder, or a folder that holds Aperio", () => {
    const home = "/Users/u";
    const base = "/Users/u/Projects/aperio";
    const offer = (paths) => folderToOffer(paths.map((path) => ({ path, write: false })), { home, base });
    assert.equal(offer(["/Users/u/Downloads/a.txt"]), "/Users/u/Downloads");
    assert.equal(offer(["/Users/u/a.txt"]), null);
    assert.equal(offer(["/tmp.txt"]), null);
    assert.equal(offer(["/Users/u/Projects/a.txt"]), null);
    assert.equal(offer(["/Users/u/Downloads/a.txt", "/Users/u/Desktop/b.txt"]), null);
  });
});

describe("decideSandboxAsk", () => {
  test("an unknown or used token runs nothing", async () => {
    const r = await decideSandboxAsk("sbx_000000000000", "once");
    assert.match(r.text, /expired or was already answered/);
  });
});
