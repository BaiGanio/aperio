import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { mountFolderRoutes } from "../../../lib/routes/api-folders.js";

const isWindows = process.platform === "win32";
let dir;
let server;

before(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "aperio-folders-")));
  for (const name of ["10", "9", "Invoices", ".hidden", "Locked"]) mkdirSync(join(dir, name));
  writeFileSync(join(dir, "secret-plans.txt"), "x");
  symlinkSync(join(dir, "Invoices"), join(dir, "Shortcut"), isWindows ? "junction" : "dir");
  if (!isWindows) {
    symlinkSync(join(dir, "nowhere"), join(dir, "Broken"));
    symlinkSync(join(dir, "secret-plans.txt"), join(dir, "FileLink"));
    chmodSync(join(dir, "Locked"), 0o000);
  }
  const app = express();
  mountFolderRoutes(app);
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  if (!isWindows) chmodSync(join(dir, "Locked"), 0o700);
  rmSync(dir, { recursive: true, force: true });
});

async function list(query = "") {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/folders${query}`);
  return { status: res.status, body: await res.json() };
}

const at = (path) => list(`?${new URLSearchParams({ path })}`);
const names = ({ body }) => body.folders.map(({ name }) => name);

describe("GET /folders", () => {
  test("lists folders in natural order, never files or hidden folders", async () => {
    const result = await at(dir);
    assert.equal(result.status, 200);
    assert.deepEqual(names(result), ["9", "10", "Invoices", "Locked", "Shortcut"]);
    assert.doesNotMatch(JSON.stringify(result.body), /secret-plans/);
    assert.equal(result.body.limitedTo, null);
  });

  test("gives the way back up to the top", async () => {
    const { body } = await at(join(dir, "Invoices"));
    assert.deepEqual(body.crumbs.slice(-2).map(({ path }) => path), [dir, join(dir, "Invoices")]);
    assert.deepEqual(body.folders, []);
  });

  test("shows the real place when the path has dots or a link", async () => {
    assert.equal((await at(join(dir, "Shortcut"))).body.path, join(dir, "Invoices"));
    assert.equal((await at(`${dir}/Invoices/../9`)).body.path, join(dir, "9"));
  });

  test("marks a folder it cannot open, and refuses to list it", { skip: isWindows || process.getuid?.() === 0 }, async () => {
    const { body } = await at(dir);
    assert.equal(body.folders.find(({ name }) => name === "Locked").canOpen, false);
    assert.equal((await at(join(dir, "Locked"))).status, 403);
  });

  test("says no to a missing folder, a file, and a bad path", async () => {
    assert.equal((await at(join(dir, "nope"))).status, 404);
    assert.equal((await at(join(dir, "secret-plans.txt"))).status, 404);
    assert.equal((await list("?path=")).status, 400);
    assert.equal((await list("?path=a&path=b")).status, 400);
    assert.equal((await list("?path=%00")).status, 400);
  });

  test("stops at 500 folders and says so", async () => {
    const many = join(dir, "10");
    for (let i = 0; i < 501; i++) mkdirSync(join(many, String(i)));
    const { body } = await at(many);
    assert.equal(body.folders.length, 500);
    assert.equal(body.limitedTo, 500);
  });

  test("starts somewhere when no path is given", async () => {
    const { status, body } = await list();
    assert.equal(status, 200);
    assert.ok(body.path);
  });
});
