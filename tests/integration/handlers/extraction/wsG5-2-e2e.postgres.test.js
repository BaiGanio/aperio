import "#require-box";
import { test } from "node:test";
import { createProbeDatabase } from "../../../helpers/probeDatabase.js";
import { corpusSkip, defineBillSuite } from "./billSuite.js";

const PG_URL = process.env.APERIO_E2E_POSTGRES_URL;
const skip = PG_URL ? corpusSkip : "APERIO_E2E_POSTGRES_URL not set";

async function openStore() {
  const probe = await createProbeDatabase(PG_URL, "ws3");
  try {
    const { PostgresStore } = await import("../../../../db/postgres.js");
    const store = await PostgresStore.init();
    const closeStore = async () => {
      await store.pool?.end?.();
      await probe.drop();
    };
    return { store, closeStore };
  } catch (err) {
    await probe.drop();
    throw err;
  }
}

defineBillSuite({
  title: "T-G5.2 (Postgres) — sample bill end to end",
  skip,
  openStore,
  workbook: "wsG5-2-heating-bill-postgres.xlsx",
});

if (skip) {
  test("T-G5.2 (Postgres) skipped", (t) => { t.diagnostic(skip); });
}
