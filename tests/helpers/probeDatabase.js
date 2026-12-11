import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";

const POLL_MS = 25;

async function waitForSessionsToClose(admin, name, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await admin.query(
      `SELECT count(*)::int AS open FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend'`,
      [name],
    );
    if (rows[0].open === 0) return;
    await sleep(POLL_MS);
  }
}

export async function createProbeDatabase(serverUrl, label, { Pool = pg.Pool, closeTimeoutMs = 10_000 } = {}) {
  const name = `aperio_${label}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const admin = new Pool({ connectionString: serverUrl });
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } catch (err) {
    await admin.end();
    throw err;
  }

  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url.toString();

  return {
    name,
    url: url.toString(),
    async drop() {
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
      try {
        await waitForSessionsToClose(admin, name, closeTimeoutMs);
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    },
  };
}
