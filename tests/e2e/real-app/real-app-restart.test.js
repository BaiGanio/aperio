import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { request, startRealApp } from "../helpers/real-app-helper.js";

const readyLines = (app) => app.stdout.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).filter((line) => line.type === "ready");

async function until(check, what, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(50);
  }
  assert.fail(`timed out: ${what}`);
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("after a restart the same process runs, so Ctrl+C still stops it", { skip: process.platform === "win32" }, async (t) => {
  const app = await startRealApp(t, {
    readyTimeout: 25_000,
    env: {
      APERIO_E2E_SKIP_BOOT: "0", APERIO_E2E_INJECT_AGENT: "1", AI_PROVIDER: "stub", EMBEDDING_PROVIDER: "none",
      DB_BACKEND: "sqlite", SQLITE_PATH: "restart.db", APERIO_CODEGRAPH: "off", APERIO_DOCGRAPH: "off",
      IDLE_SHUTDOWN: "off", APERIO_AUTH_TOKEN: "", APERIO_SUPERVISED: "0",
    },
  });
  for (const count of [2, 3]) {
    const res = await request({ ...app, port: readyLines(app).at(-1).port }, "/api/restart", { method: "POST", headers: { "X-Aperio-Client": "e2e" } });
    assert.equal(res.status, 200);
    await until(() => readyLines(app).length === count, "ready after restart");
    assert.equal(readyLines(app).at(-1).pid, app.pid);
  }
  process.kill(app.pid, "SIGINT");
  await until(() => !alive(app.pid), "stopped by SIGINT");
  await sleep(300);
  assert.equal(readyLines(app).length, 3);
});
