import { mock } from "node:test";
import { createRequire } from "node:module";

const childProcess = createRequire(import.meta.url)("node:child_process");
const fakeKeyStore = () => "ab".repeat(32);
mock.method(childProcess, "execSync", fakeKeyStore);
mock.method(childProcess, "execFileSync", fakeKeyStore);

const { SqliteStore } = await import("../../../../db/sqlite.js");
const store = await SqliteStore.init();

const actions = {
  write: ({ key }) => store.setSetting(key, { kept: true }),
  read: ({ key }) => store.getSetting(key),
  close: () => store.close(),
};

process.on("message", async (message) => {
  try {
    process.send({ value: await actions[message.action](message) ?? null });
  } catch (err) {
    process.send({ error: `${err.code ?? ""} ${err.message}` });
  }
  if (message.action === "close") process.disconnect();
});
process.send({ value: "ready" });
