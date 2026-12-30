import "#require-box";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionLogger } from "../../../lib/helpers/logger.js";
import { redactDeep } from "../../../lib/helpers/redactSecrets.js";

const FAKE = `ghp_${"FAKE".repeat(9)}`;
const dir = mkdtempSync(join(tmpdir(), "aperio-log-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("a secret in an extra field does not reach the log file", async () => {
  const log = createSessionLogger("s1", dir);
  const args = { sql: `SELECT '${FAKE}'`, list: [{ deep: [FAKE] }], limit: 5, when: new Date(0), link: new URL(`https://x.test/${FAKE}`) };
  const cause = Object.assign(new Error("inner"), { sql: FAKE });
  const done = new Promise((resolve) => log.on("finish", () => setTimeout(resolve, 50)));
  log.error(`query failed ${FAKE}`, { args, cause, note: FAKE });
  log.end();
  await done;
  const text = readFileSync(join(dir, "s1.log"), "utf8");
  assert.ok(!text.includes(FAKE), text);
  const line = JSON.parse(text);
  assert.equal(line.args.sql, "SELECT '[REDACTED:github-token]'");
  assert.equal(line.args.limit, 5);
  assert.equal(line.args.when, "1970-01-01T00:00:00.000Z");
  assert.ok(args.sql.includes(FAKE), "the caller's own object is not changed");
});

test("loops and very deep values end", () => {
  const loop = { secret: FAKE };
  loop.self = loop;
  const clean = redactDeep(loop);
  assert.equal(clean.secret, "[REDACTED:github-token]");
  assert.equal(clean.self, clean);
  let deep = FAKE;
  for (let i = 0; i < 50_000; i++) deep = { deep };
  assert.ok(!JSON.stringify(redactDeep(deep)).includes(FAKE));
});
