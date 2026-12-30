// export_data / import_data touch the filesystem at a model-chosen path. They
// must refuse a path outside the allowed folders (or a secret file), the same
// boundary write_file/read_file enforce — otherwise a prompt-injected model
// could overwrite ~/.zshrc or read ~/.ssh/id_rsa through these tools.

import "#require-box";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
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

test("export replaces an earlier export at the same path", async () => {
  const again = join(allowed, "again.json");
  writeFileSync(again, "old content");
  const r = await exportDataHandler({ store }, { output_path: again });
  assert.match(text(r), /✅ Exported/);
  assert.equal(JSON.parse(readFileSync(again, "utf8")).aperio_export, 1);
});

test("export does not follow a dangling link out of the allowed folders", async () => {
  const target = join(outside, "planted.json");
  const link = join(allowed, "dangling.json");
  symlinkSync(target, link);
  const r = await exportDataHandler({ store }, { output_path: link });
  assert.doesNotMatch(text(r), /✅ Exported/);
  assert.equal(existsSync(target), false);
});

test("export does not leave the allowed folders through a folder link and ..", async () => {
  mkdirSync(join(outside, "sub"), { recursive: true });
  symlinkSync(join(outside, "sub"), join(allowed, "sub-link"));
  await exportDataHandler({ store }, { output_path: `${allowed}/sub-link/../escaped.json` });
  assert.equal(existsSync(join(outside, "escaped.json")), false);
});

test("a link to a secret file is refused for export and import", async () => {
  const env = join(allowed, ".env");
  const link = join(allowed, "innocent.json");
  writeFileSync(env, "API_KEY=hunter2");
  symlinkSync(env, link);
  assert.match(text(await exportDataHandler({ store }, { output_path: link })), /not allowed to write/);
  assert.equal(readFileSync(env, "utf8"), "API_KEY=hunter2");
  const read = text(await importDataHandler({ store }, { input_path: link }));
  assert.match(read, /not allowed to read/);
  assert.doesNotMatch(read, /API_KEY/);
});
