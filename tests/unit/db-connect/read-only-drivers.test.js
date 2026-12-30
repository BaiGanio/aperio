import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pg from "pg";
import { classify } from "../../../lib/db-connect/classify.js";
import { mssqlReadProblem } from "../../../lib/db-connect/mssql-read.js";
import { MssqlDriver } from "../../../lib/db-connect/drivers/mssql.js";
import { PostgresDriver } from "../../../lib/db-connect/drivers/postgres.js";

const HIDDEN_WRITE = "SELECT 'x\\' ; DROP TABLE t --'";

function makeMssqlPool() {
  const sent = [];
  const request = () => Object.assign(new EventEmitter(), {
    input() { return this; },
    cancel() {},
    query(sql) {
      sent.push(sql);
      this.emit("recordset", { n: {} });
      this.emit("row", { n: 1 });
      this.emit("done");
    },
  });
  return { sent, request };
}

describe("SQL Server reads", () => {
  for (const sql of [
    "SELECT * FROM orders",
    "WITH o AS (SELECT * FROM orders) SELECT COUNT(*) FROM o",
    "SELECT * FROM log WHERE action = 'DROP TABLE t; EXEC x'",
    "SELECT [update], [a;b] FROM [set]",
    "SELECT updated_at, dataset FROM t ORDER BY id OFFSET 0 ROWS FETCH NEXT 5 ROWS ONLY",
    "SELECT 'C:\\dir\\' AS folder",
  ]) test(`allows ${sql}`, () => assert.equal(mssqlReadProblem(sql), null));

  for (const sql of [
    HIDDEN_WRITE,
    "SELECT 1 AS [a'b]; DROP TABLE t --'",
    "SELECT 1 DROP TABLE t",
    "SELECT 1 EXEC xp_cmdshell 'x'",
    "SELECT * INTO copy FROM orders",
    "WITH o AS (SELECT * FROM orders) DELETE FROM o",
    "SELECT * FROM OPENROWSET('a', 'b', 'c')",
    "SHOW x",
  ]) test(`refuses ${sql}`, () => assert.equal(typeof mssqlReadProblem(sql), "string"));

  test("the driver sends nothing when it refuses", async () => {
    const pool = makeMssqlPool();
    const driver = new MssqlDriver(pool, { readOnly: true });
    assert.equal(classify(HIDDEN_WRITE).class, "read");
    await assert.rejects(() => driver.runRead(HIDDEN_WRITE), { userFacing: true });
    assert.deepEqual(pool.sent, []);
  });

  test("the driver still runs a normal read", async () => {
    const pool = makeMssqlPool();
    const { rows } = await new MssqlDriver(pool, { readOnly: true }).runRead("SELECT 1 AS n");
    assert.deepEqual(rows, [{ n: 1 }]);
    assert.deepEqual(pool.sent, ["SELECT 1 AS n"]);
  });
});

describe("Postgres reads", () => {
  test("use the protocol that accepts only one statement, also without params", async () => {
    const queries = [];
    const client = {
      release() {},
      async query(query) { queries.push(query); return { rows: [], fields: [] }; },
    };
    await new PostgresDriver({ connect: async () => client }).runRead("SELECT 1");
    const declare = queries.find((query) => query.text?.startsWith("DECLARE"));
    assert.equal(new pg.Query(declare).requiresPreparation(), true);
  });
});
