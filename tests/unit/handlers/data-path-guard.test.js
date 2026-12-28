// export_data / import_data touch the filesystem at a model-chosen path. They
// must refuse a path outside the allowed folders (or a secret file), the same
// boundary write_file/read_file enforce — otherwise a prompt-injected model
// could overwrite ~/.zshrc or read ~/.ssh/id_rsa through these tools.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setAllowlist } from "../../../lib/routes/paths.js";
import { exportDataHandler, importDataHandler } from "../../../lib/handlers/data/dataHandlers.js";

const store = {
  exportAll: async () => ({ memories: [], wiki_articles: [] }),
  importAll: async () => ({ imported: { memories: 0, wiki: 0 }, skipped: { memories: 0, wiki: 0 }, rejected: [], importedIds: [] }),
};
const text = (r) => r.content[0].text;

const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-data-guard-")));
const allowed = join(root, "allowed");
const outside = join(root, "outside");

before(async () => {
  mkdirSync(allowed, { recursive: true });
  mkdirSync(outside, { recursive: true });
  await setAllowlist([allowed]);
});
after(() => { rmSync(root, { recursive: true, force: true }); });

test("export refuses a chosen path outside the allowed folders", async () => {
  const victim = join(outside, "victim.txt");
  writeFileSync(victim, "original");
  const r = await exportDataHandler({ store }, { output_path: victim });
  assert.match(text(r), /not allowed to write/);
  assert.equal(readFileSync(victim, "utf8"), "original");
});

test("export writes a path inside an allowed folder", async () => {
  const good = join(allowed, "backup.json");
  const r = await exportDataHandler({ store }, { output_path: good });
  assert.match(text(r), /✅ Exported/);
  assert.ok(existsSync(good));
});

test("export refuses a secret file even inside an allowed folder", async () => {
  const r = await exportDataHandler({ store }, { output_path: join(allowed, ".env") });
  assert.match(text(r), /not allowed to write/);
});

test("import refuses a path outside the allowed folders", async () => {
  const secret = join(outside, "secret.json");
  writeFileSync(secret, "{}");
  const r = await importDataHandler({ store }, { input_path: secret });
  assert.match(text(r), /not allowed to read/);
});
