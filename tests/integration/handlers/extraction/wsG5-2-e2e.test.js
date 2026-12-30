import "#require-box";
import { corpusSkip, defineBillSuite } from "./billSuite.js";

async function openStore() {
  const oldPath = process.env.SQLITE_PATH;
  process.env.SQLITE_PATH = ":memory:";
  const { SqliteStore } = await import("../../../../db/sqlite.js");
  const store = await SqliteStore.init();
  const closeStore = () => {
    if (oldPath) process.env.SQLITE_PATH = oldPath; else delete process.env.SQLITE_PATH;
    store.close?.();
  };
  return { store, closeStore };
}

defineBillSuite({
  title: "T-G5.2 — sample bill end to end",
  skip: corpusSkip,
  openStore,
  workbook: "wsG5-2-heating-bill.xlsx",
});
