import "#require-box";
import test from "node:test";
import assert from "node:assert/strict";
import { createProbeDatabase } from "../../helpers/probeDatabase.js";

const SERVER_URL = "postgres://user:pw@localhost:5432/aperio_test";

function fakePool(openSessions, { failOn } = {}) {
  const log = [];
  class Pool {
    async query(sql) {
      const step = sql.match(/^(CREATE|SELECT|DROP)/)[0];
      log.push(step);
      if (step === failOn) throw new Error(`${step} failed`);
      if (step !== "SELECT") return { rows: [] };
      return { rows: [{ open: openSessions.length > 1 ? openSessions.shift() : openSessions[0] }] };
    }
    async end() { log.push("END"); }
  }
  return { Pool, log };
}

test("drop waits until every session is closed", async () => {
  const { Pool, log } = fakePool([2, 1, 0]);
  const db = await createProbeDatabase(SERVER_URL, "unit", { Pool });
  await db.drop();
  assert.deepEqual(log, ["CREATE", "SELECT", "SELECT", "SELECT", "DROP", "END"]);
});

test("drop still removes the database when a session never closes", async () => {
  const { Pool, log } = fakePool([1]);
  const db = await createProbeDatabase(SERVER_URL, "unit", { Pool, closeTimeoutMs: 60 });
  await db.drop();
  assert.deepEqual(log.slice(-2), ["DROP", "END"]);
});

test("the admin connection closes when the database cannot be created or dropped", async () => {
  const create = fakePool([0], { failOn: "CREATE" });
  await assert.rejects(createProbeDatabase(SERVER_URL, "unit", { Pool: create.Pool }), /CREATE failed/);
  assert.equal(create.log.at(-1), "END");

  const drop = fakePool([0], { failOn: "DROP" });
  const db = await createProbeDatabase(SERVER_URL, "unit", { Pool: drop.Pool });
  await assert.rejects(db.drop(), /DROP failed/);
  assert.equal(drop.log.at(-1), "END");
});

test("DATABASE_URL points at the new database and comes back after drop", async (t) => {
  const before = process.env.DATABASE_URL;
  t.after(() => { if (before === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = before; });
  process.env.DATABASE_URL = "postgres://before";
  const { Pool } = fakePool([0]);
  const db = await createProbeDatabase(SERVER_URL, "unit", { Pool });
  assert.equal(process.env.DATABASE_URL, db.url);
  assert.match(db.url, /\/aperio_unit_[0-9a-f]{16}$/);
  await db.drop();
  assert.equal(process.env.DATABASE_URL, "postgres://before");
});
