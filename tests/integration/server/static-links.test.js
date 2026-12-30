import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { listen } from "../../helpers/listen.js";
import { serveInside } from "../../../lib/server/workspaceFiles.js";
import { registerSetupRoutes } from "../../../lib/server/setupRoutes.js";

const CANARY = "canary-text";
const TOKEN = "static-links-token";

function workspace(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-static-links-")));
  const cwd = process.cwd();
  const savedToken = process.env.APERIO_AUTH_TOKEN;
  t.after(() => {
    process.chdir(cwd);
    if (savedToken === undefined) delete process.env.APERIO_AUTH_TOKEN;
    else process.env.APERIO_AUTH_TOKEN = savedToken;
    rmSync(root, { recursive: true, force: true });
  });
  process.env.APERIO_AUTH_TOKEN = TOKEN;
  process.chdir(root);
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "private.txt"), CANARY);
  writeFileSync(join(outside, "index.html"), CANARY);
  for (const mount of ["scratch", "uploads"]) {
    const folder = join(root, "var", mount, "chat");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "report one.txt"), "hello");
    writeFileSync(join(folder, "id_rsa"), CANARY);
    symlinkSync(join(outside, "private.txt"), join(folder, "leak.txt"));
    symlinkSync(outside, join(folder, "leakdir"));
    symlinkSync(join(outside, "index.html"), join(folder, "index.html"));
    symlinkSync(join(folder, "report one.txt"), join(folder, "inner.txt"));
    symlinkSync(join(folder, "id_rsa"), join(folder, "key.txt"));
  }
  const app = express();
  registerSetupRoutes({
    app, root, PORT: 0,
    isBootstrapped: () => true, getBootstrapMeta: () => ({}), getBootstrapStarted: () => false,
    setBootstrapStarted: () => {}, getAppReady: () => true, bootAppOnce: async () => {},
  });
  return app;
}

test("workspace files are served, links that leave the workspace and secret files are not", async (t) => {
  const base = await listen(t, workspace(t));
  const get = async (path, headers = {}) => {
    const res = await fetch(base + path, { headers: { authorization: `Bearer ${TOKEN}`, ...headers } });
    return { status: res.status, body: await res.text(), headers: res.headers };
  };
  for (const mount of ["/scratch", "/uploads"]) {
    const ok = await get(`${mount}/chat/report%20one.txt`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body, "hello");
    assert.equal(ok.headers.get("content-security-policy"), "sandbox");
    assert.equal((await get(`${mount}/chat/inner.txt`)).body, "hello");
    assert.equal((await get(`${mount}/chat/report%20one.txt`, { range: "bytes=0-1" })).body, "he");
    for (const name of ["leak.txt", "leakdir/private.txt", "index.html", "", "leakdir/", "id_rsa", "key.txt", "%6ceak.txt", "missing.txt"]) {
      const bad = await get(`${mount}/chat/${name}`);
      assert.equal(bad.status, 404, `${mount} ${name}`);
      assert.ok(!bad.body.includes(CANARY), `${mount} ${name}`);
    }
  }
});

test("round-table records are private to the file tools, but the browser can open them", async (t) => {
  workspace(t);
  const dir = join(process.cwd(), "var", "roundtables");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifesto.md"), "words");
  symlinkSync(join(process.cwd(), "outside", "private.txt"), join(dir, "leak.md"));
  const app = express();
  app.use("/roundtables", serveInside(dir, { isRefused: () => false }));
  const base = await listen(t, app);
  assert.equal(await (await fetch(`${base}/roundtables/manifesto.md`)).text(), "words");
  assert.equal((await fetch(`${base}/roundtables/leak.md`)).status, 404);
});
