import { test } from "node:test";
import assert from "node:assert/strict";
import express, { Router } from "express";
import { mountMetaRoutes } from "../../../lib/routes/api-meta.js";

test("GET /capabilities refuses a flood of calls", async (t) => {
  const router = Router();
  const handle = mountMetaRoutes(router, { store: {} });
  const server = express().use("/api", router).listen(0, "127.0.0.1");
  t.after(() => {
    handle?.stop?.();
    server.closeAllConnections();
    server.close();
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const status = async () => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/capabilities`);
    await res.arrayBuffer();
    return res.status;
  };
  for (let i = 0; i < 30; i++) assert.equal(await status(), 200);
  assert.equal(await status(), 429);
});
