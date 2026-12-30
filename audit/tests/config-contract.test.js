// T2.5 — audit/scripts/config-contract.js (aperio-continuous-audit-tests.md, T2.5).
//
// Verify-first proof for the config drift gate: an unregistered env read
// fails with its location named, a reviewed/platform exception passes, and
// today's real scan is asserted clean (no unregistered reads).

import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  envReadsInSource, checkConfigContract, REVIEWED_EXCEPTIONS, scanEnvReads, stripComments,
} from "../scripts/config-contract.js";

describe("audit/scripts/config-contract.js", () => {
  test("envReadsInSource finds both process.env.X and process.env['X'] forms", () => {
    const src = `
const a = process.env.FOO_BAR;
const b = process.env["BAZ_QUX"];
const c = process.env['ANOTHER_ONE'];
`;
    assert.deepStrictEqual([...envReadsInSource(src)].sort(), ["ANOTHER_ONE", "BAZ_QUX", "FOO_BAR"]);
  });

  test("envReadsInSource ignores comment-only mentions (the exact 'process.env.X' prose false positive)", () => {
    const src = `
// instead of rewriting the ~280 existing \`process.env.X\` reads to something else
/* another mention of process.env.X in a block comment */
const real = process.env.REAL_VAR;
`;
    assert.deepStrictEqual([...envReadsInSource(src)], ["REAL_VAR"]);
  });

  test("T2.5 — an unregistered env read fails with its file location named", () => {
    const result = checkConfigContract({
      registeredKeys: new Set(["KNOWN_VAR"]),
      exceptions: {},
      byVar: { KNOWN_VAR: ["lib/a.js"], MYSTERY_VAR: ["lib/b.js", "lib/c.js"] },
    });
    assert.strictEqual(result.ok, false);
    assert.deepStrictEqual(result.unregistered, [{ key: "MYSTERY_VAR", readIn: ["lib/b.js", "lib/c.js"] }]);
  });

  test("T2.5 — a reviewed/platform exception passes without being registered", () => {
    const result = checkConfigContract({
      registeredKeys: new Set(["KNOWN_VAR"]),
      exceptions: { HOME: "OS-set" },
      byVar: { KNOWN_VAR: ["lib/a.js"], HOME: ["lib/b.js"] },
    });
    assert.strictEqual(result.ok, true);
  });

  test("T5.1 red/green proof — removing the exception entry for the same read flips the gate back to failing", () => {
    const byVar = { MYSTERY_VAR: ["lib/b.js"] };
    const red = checkConfigContract({ registeredKeys: new Set(), exceptions: {}, byVar });
    assert.strictEqual(red.ok, false);
    const green = checkConfigContract({ registeredKeys: new Set(), exceptions: { MYSTERY_VAR: "reviewed" }, byVar });
    assert.strictEqual(green.ok, true);
    const redAgain = checkConfigContract({ registeredKeys: new Set(), exceptions: {}, byVar });
    assert.strictEqual(redAgain.ok, false);
  });

  test("current real state — no unregistered env reads remain (APERIO_LLAMACPP_RUNTIME_DIR and " +
    "APERIO_LOG_CACHE_FINGERPRINT are now registered in lib/config.js)", () => {
    const result = checkConfigContract();
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(result.unregistered, []);
  });

  test("current real state — the documented OS/internal exceptions are all actually read somewhere " +
    "(a stale exception entry would go silent, not fail loud, so pin the live ones)", () => {
    const byVar = scanEnvReads();
    const stale = Object.keys(REVIEWED_EXCEPTIONS).filter((name) => !(name in byVar));
    assert.deepStrictEqual(
      stale, [],
      `exception entries no longer read in lib/, mcp/, db/, server.js or bootstrap.js: ${stale.join(", ")}`,
    );
  });

  test("a `//` comment naming a glob path does not swallow the code after it " +
    "(lib/server.js:203's `/api/*` opened a fake block comment and hid a real env read)", () => {
    // The later `/* ... */` is what made this bite in lib/server.js: it closed
    // the comment the `/api/*` glob had opened, so everything between the two
    // vanished. Without a closing `*/` anywhere the old regex simply failed to
    // match and the bug stayed invisible — so the fixture needs both halves.
    const src = [
      "// AUTH-01: opt-in gate on /api/* (no-op unless APERIO_AUTH_TOKEN set).",
      "const later = process.env.APERIO_AFTER_THE_COMMENT;",
      "try { shutdown(); } catch { /* non-fatal */ }",
      "const t = process.env.APERIO_AUTH_TOKEN;",
    ].join("\n");
    assert.deepStrictEqual(
      [...envReadsInSource(src)].sort(),
      ["APERIO_AFTER_THE_COMMENT", "APERIO_AUTH_TOKEN"],
    );
  });

  test("stripComments keeps a `//` or `/*` that lives inside a string literal", () => {
    assert.match(stripComments('const u = "https://x.test/api/*";'), /https:\/\/x\.test\/api/);
    assert.deepStrictEqual(
      [...envReadsInSource('const u = "https://x.test/*"; const v = process.env.AFTER_URL;')],
      ["AFTER_URL"],
    );
  });

  test("real block comments and line comments are still stripped", () => {
    assert.deepStrictEqual([...envReadsInSource("/* process.env.IN_BLOCK */")], []);
    assert.deepStrictEqual([...envReadsInSource("// process.env.IN_LINE")], []);
    assert.deepStrictEqual(
      [...envReadsInSource("/* a */ const x = process.env.REAL_ONE; // process.env.FAKE")],
      ["REAL_ONE"],
    );
  });
});
