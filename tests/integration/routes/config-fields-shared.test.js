import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mountConfigRoutes } from "../../../lib/routes/api-config.js";
import { describeSetting } from "../../../lib/config-fields.js";
import { guideSettings } from "../../../lib/settings-guide/guide.js";
import { CONFIG } from "../../../lib/config.js";

async function pageFields() {
  let handler;
  mountConfigRoutes({ get: (_path, run) => { handler = run; } }, { store: { getSettings: async () => ({}) }, envPath: "/does/not/exist" });
  let body;
  await handler({}, { json: (data) => { body = data; }, status() { return this; } });
  return new Map(body.fields.map((field) => [field.key, field]));
}

test("T-A2 the Config page and the tool describe every setting the same way", async () => {
  const fields = await pageFields();
  for (const entry of CONFIG) {
    const shared = describeSetting(entry, { locked: false });
    const shown = fields.get(entry.key);
    for (const name of ["label", "help", "category", "categoryTitle", "advanced", "editable", "options", "needsRestart", "provider"]) {
      assert.deepEqual(shown[name], shared[name], `${entry.key}.${name}`);
    }
    const text = guideSettings({ query: entry.key, settings: {} });
    assert.ok(text.includes(`${shown.label} (${entry.key})`), entry.key);
    if (shown.help) assert.ok(text.includes(shown.help.replace(/\s+/g, " ").trim().slice(0, 100)), entry.key);
    if (shown.options) assert.ok(text.includes(shown.options.join(", ")), entry.key);
  }
});
