import "#require-box";
import { afterEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import mssql from "mssql";
import { openMssql } from "../../../lib/db-connect/drivers/mssql.js";

const SERVER = { host: "db.test", database: "shop", user: "u", password: "p" };

function fakePool(connect) {
  const configs = [];
  mock.method(mssql, "ConnectionPool", function ConnectionPool(config) {
    configs.push(config);
    this.connect = async () => connect?.() ?? this;
  });
  return configs;
}
const failing = (message) => () => { throw Object.assign(new Error(message), { code: "ESOCKET" }); };

afterEach(() => mock.restoreAll());

describe("SQL Server certificate", () => {
  test("is checked by default, on an encrypted connection", async () => {
    const configs = fakePool();
    await openMssql(SERVER);
    assert.deepEqual(configs[0].options, { encrypt: true, trustServerCertificate: false });
  });

  test("is not checked only when the connection says so with true", async () => {
    const configs = fakePool();
    for (const trustServerCertificate of [true, "false", 1, null]) await openMssql({ ...SERVER, trustServerCertificate });
    assert.deepEqual(configs.map((config) => config.options.trustServerCertificate), [true, false, false, false]);
  });

  test("a certificate error says what to do", async () => {
    for (const message of ["self-signed certificate", "unable to verify the first certificate", "Hostname/IP does not match certificate's altnames"]) {
      fakePool(failing(message));
      await assert.rejects(openMssql(SERVER), (err) => err.userFacing && err.message.includes(message) && /Trust the server's certificate/.test(err.message));
      mock.restoreAll();
    }
  });

  test("other errors stay as they are", async () => {
    fakePool(failing("Failed to connect to db.test:1433"));
    await assert.rejects(openMssql(SERVER), { message: "Failed to connect to db.test:1433", code: "ESOCKET" });
  });
});
