import "#require-box";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createAuthGuard } from "../../../lib/helpers/authGuard.js";
import { buildAllowedHosts, createNetGuard } from "../../../lib/helpers/netGuard.js";

const TOKEN = "test-token";
const VARIANTS = ["/api", "/API", "/Api", "/aPI"];
let server, base, savedToken;

before(async () => {
  savedToken = process.env.APERIO_AUTH_TOKEN;
  process.env.APERIO_AUTH_TOKEN = TOKEN;
  const app = express();
  app.use(createNetGuard({ allowedHosts: buildAllowedHosts("127.0.0.1") }));
  app.use(createAuthGuard());
  app.use("/api", express.Router()
    .get("/memories", (_req, res) => res.json({ ok: true }))
    .put("/settings/x", (_req, res) => res.json({ ok: true })));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (savedToken === undefined) delete process.env.APERIO_AUTH_TOKEN;
  else process.env.APERIO_AUTH_TOKEN = savedToken;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const status = async (path, options) => (await fetch(base + path, options)).status;
const authorization = `Bearer ${TOKEN}`;

describe("API guards ignore letter case, as Express does", () => {
  for (const prefix of VARIANTS) {
    test(`${prefix} needs the token`, async () => {
      assert.equal(await status(`${prefix}/memories`), 401);
      assert.equal(await status(`${prefix}/memories`, { headers: { authorization } }), 200);
    });
    test(`${prefix} needs the client header for a change`, async () => {
      assert.equal(await status(`${prefix}/settings/x`, { method: "PUT", headers: { authorization } }), 403);
      assert.equal(await status(`${prefix}/settings/x`, { method: "PUT", headers: { authorization, "x-aperio-client": "1" } }), 200);
    });
  }
});
