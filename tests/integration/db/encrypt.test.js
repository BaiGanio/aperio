// tests/db/encrypt.test.js
//
// Tests for db/encrypt.js — AES-256-GCM encryption for SQLite databases.
// Only exported API functions are tested: isEncryptionEnabled, getOrCreateKey,
// prepareDatabase, and finalizeDatabase. Internal helpers (encrypt, decrypt,
// getTempPath, removeTempFiles) are tested indirectly through the public API.
//
// execSync is mocked for keychain tests; all fs operations use real temp files
// to avoid crashing winston/logger (which imports fs internally).

import "#require-box";
import { describe, test, mock, after, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Database from "better-sqlite3";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, unlinkSync, readdirSync, statSync, utimesSync } from "node:fs";

const require = createRequire(import.meta.url);

// ─── Shared mock state for execSync (keychain operations only) ─────────────
let mockExecResult = "";
let mockExecThrow = false;
let execHandler = null;

// ─── Cache-busting import helper ───────────────────────────────────────────
const _cacheBust = () => `../../../db/encrypt.js?t=${Date.now()}_${Math.random().toString(36).slice(2)}`;

// ─── Mock execSync + execFileSync ONCE ────────────────────────────────────
// Both are only used for platform keychain commands — no winston dependency.
// The macOS path (macGetKey/macStoreKeyRaw) uses execFileSync; leaving it
// unmocked made these tests hit the REAL login keychain on a Mac dev machine
// (SecurityAgent password popups mid-test, stray "aperio" entries written).
before(() => {
  const cp = require("node:child_process");
  const fake = (...args) => {
    if (execHandler) return execHandler(...args);
    if (mockExecThrow) throw new Error(mockExecThrow);
    return mockExecResult;
  };
  mock.method(cp, "execSync", fake);
  mock.method(cp, "execFileSync", fake);
});

afterEach(() => {
  mockExecResult = "";
  mockExecThrow = false;
  delete process.env.APERIO_DB_ENCRYPT;
});

const savedAppData = process.env.APPDATA;
const appData = mkdtempSync(join(tmpdir(), "aperio-enc-appdata-"));
process.env.APPDATA = appData;
after(() => {
  rmSync(appData, { recursive: true, force: true });
  if (savedAppData === undefined) delete process.env.APPDATA;
  else process.env.APPDATA = savedAppData;
});

function storeKey(hex) {
  mockExecResult = hex;
  mkdirSync(join(appData, "aperio"), { recursive: true });
  writeFileSync(join(appData, "aperio", "db.key"), "sealed");
}

// ─── Temp file helpers ─────────────────────────────────────────────────────
let _tmpCounter = 0;
function tmpPath(name) {
  _tmpCounter++;
  return join(tmpdir(), `aperio-enc-test-${_tmpCounter}-${name}`);
}
function cleanup(...paths) {
  for (const p of paths) {
    try { if (existsSync(p)) unlinkSync(p); } catch { /* ignore */ }
  }
}

// =============================================================================
// isEncryptionEnabled
// =============================================================================
describe("isEncryptionEnabled", () => {
  test("returns false when env var is not set", async () => {
    delete process.env.APERIO_DB_ENCRYPT;
    const { isEncryptionEnabled } = await import(_cacheBust());
    assert.strictEqual(isEncryptionEnabled(), false);
  });

  test("returns true when env var is 1", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    const { isEncryptionEnabled } = await import(_cacheBust());
    assert.strictEqual(isEncryptionEnabled(), true);
  });

  test("returns false when env var is 0", async () => {
    process.env.APERIO_DB_ENCRYPT = "0";
    const { isEncryptionEnabled } = await import(_cacheBust());
    assert.strictEqual(isEncryptionEnabled(), false);
  });
});

// =============================================================================
// getOrCreateKey
// =============================================================================
describe("getOrCreateKey", () => {
  test("returns null when encryption is disabled", async () => {
    delete process.env.APERIO_DB_ENCRYPT;
    const mod = await import(_cacheBust());
    assert.strictEqual(mod.getOrCreateKey(), null);
  });

  test("generates and stores a new key on first run", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    mockExecResult = ""; // no existing key → generate new

    const mod = await import(_cacheBust());
    const key = mod.getOrCreateKey();
    assert.ok(key instanceof Buffer, "should return a Buffer");
    assert.strictEqual(key.length, 32, "should be 32 bytes (256 bits)");
  });

  test("retrieves an existing key", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    storeKey("ab".repeat(32));

    const mod = await import(_cacheBust());
    const key = mod.getOrCreateKey();
    assert.ok(key instanceof Buffer);
    assert.strictEqual(key.length, 32);
    assert.strictEqual(key.toString("hex"), "ab".repeat(32));
  });

  test("regenerates key when stored key has wrong length", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    mockExecResult = "too_short";

    const mod = await import(_cacheBust());
    const key = mod.getOrCreateKey();
    assert.ok(key instanceof Buffer);
    assert.strictEqual(key.length, 32, "should generate a new 32-byte key");
  });

  // macOS-only: distinguishing "key missing" from "key unreadable" relies on the
  // `security` exit code, which only the mac key path inspects.
  test("throws (never regenerates) when an existing key can't be read", { skip: process.platform !== "darwin" }, async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    mockExecThrow = "interaction not allowed"; // find -w fails → exists-but-unreadable

    const mod = await import(_cacheBust());
    assert.throws(
      () => mod.getOrCreateKey(),
      (err) => err.name === "KeyUnreadableError",
      "must surface KeyUnreadableError rather than minting a new key over real data"
    );
  });
});

describe("a key that protects data is never replaced", () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  const savedHome = process.env.HOME;
  const KEY = "ab".repeat(32);
  let root, encrypted, commands, answers;

  beforeEach(() => {
    process.env.APERIO_DB_ENCRYPT = "1";
    root = mkdtempSync(join(tmpdir(), "aperio-enc-keys-"));
    process.env.HOME = root;
    encrypted = join(root, "aperio.db");
    writeFileSync(encrypted, Buffer.alloc(64, 7));
    commands = [];
    answers = {};
    execHandler = (command, args) => {
      const line = [command, ...(Array.isArray(args) ? args : [])].join(" ");
      commands.push(line);
      for (const [part, answer] of Object.entries(answers)) if (line.includes(part)) return answer();
      return "";
    };
  });
  afterEach(() => {
    execHandler = null;
    Object.defineProperty(process, "platform", realPlatform);
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  });

  const fails = (stderr = "") => () => { throw Object.assign(new Error("Command failed"), { status: 1, stderr }); };
  const load = async (platform) => {
    Object.defineProperty(process, "platform", { ...realPlatform, value: platform });
    return import(_cacheBust());
  };
  const stored = () => commands.filter((line) => /secret-tool store|add-generic-password|ConvertFrom-SecureString/.test(line));
  const refuses = (mod) => assert.throws(() => mod.getOrCreateKey([encrypted]), { name: "KeyUnreadableError" });

  for (const platform of ["linux", "win32", "darwin"]) {
    test(`no key and an encrypted database: no new key is made [${platform}]`, async () => {
      if (platform === "linux") answers["secret-tool lookup"] = fails();
      refuses(await load(platform));
      assert.deepEqual(stored(), []);
    });

    test(`a broken key and an encrypted database: the key stays [${platform}]`, async () => {
      if (platform === "win32") {
        process.env.APPDATA = root;
        mkdirSync(join(root, "aperio"));
        writeFileSync(join(root, "aperio", "db.key"), "sealed");
      }
      for (const read of ["secret-tool lookup", "find-generic-password", "PtrToStringBSTR"]) answers[read] = () => "too_short";
      refuses(await load(platform));
      assert.deepEqual(stored(), []);
      process.env.APPDATA = appData;
    });
  }

  test("a new key is made when there is no database, or only a plain one", async () => {
    answers["secret-tool lookup"] = fails();
    const mod = await load("linux");
    writeFileSync(encrypted, "SQLite format 3\0 plain");
    assert.equal(mod.getOrCreateKey([encrypted, join(root, "missing.db")]).length, 32);
    assert.equal(stored().length, 1);
  });

  test("Linux: a failed lookup is not the same as a missing key", async () => {
    answers["secret-tool lookup"] = fails("secret-tool: Cannot autolaunch D-Bus without X11");
    const mod = await load("linux");
    assert.throws(() => mod.getOrCreateKey([]), { name: "KeyUnreadableError" });
    assert.throws(() => mod.readExistingKey(), { name: "KeyUnreadableError" });
    assert.deepEqual(stored(), []);
  });

  test("Linux: the key file still works after libsecret is installed", async () => {
    mkdirSync(join(root, ".aperio"));
    writeFileSync(join(root, ".aperio", "db.key"), KEY);
    answers["secret-tool lookup"] = fails();
    const mod = await load("linux");
    assert.equal(mod.getOrCreateKey([encrypted]).toString("hex"), KEY);
    assert.deepEqual(stored(), []);
  });

  test("Windows: a key file that cannot be opened is not replaced", async () => {
    process.env.APPDATA = root;
    mkdirSync(join(root, "aperio"));
    writeFileSync(join(root, "aperio", "db.key"), "sealed");
    answers.PtrToStringBSTR = fails("Key not valid for use in specified state");
    const mod = await load("win32");
    assert.throws(() => mod.getOrCreateKey([]), { name: "KeyUnreadableError" });
    assert.equal(readFileSync(join(root, "aperio", "db.key"), "utf8"), "sealed");
    process.env.APPDATA = appData;
  });
});

// =============================================================================
// readExistingKey  (reads, never generates)
// =============================================================================
describe("readExistingKey", () => {
  test("returns the existing key as a Buffer", async () => {
    storeKey("cd".repeat(32));
    const mod = await import(_cacheBust());
    const key = mod.readExistingKey();
    assert.ok(key instanceof Buffer);
    assert.strictEqual(key.toString("hex"), "cd".repeat(32));
  });

  test("returns null when no key exists (empty store), never generating one", async () => {
    mockExecResult = "";
    const mod = await import(_cacheBust());
    assert.strictEqual(mod.readExistingKey(), null);
  });
});

// =============================================================================
// isPlaintextSqlite
// =============================================================================
describe("isPlaintextSqlite", () => {
  test("true for a file with the SQLite header, false otherwise", async () => {
    const mod = await import(_cacheBust());
    const plain = tmpPath("plain.db");
    const blob  = tmpPath("blob.db");
    try {
      writeFileSync(plain, Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.from("x")]));
      writeFileSync(blob, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]));
      assert.strictEqual(mod.isPlaintextSqlite(plain), true);
      assert.strictEqual(mod.isPlaintextSqlite(blob), false);
      assert.strictEqual(mod.isPlaintextSqlite(tmpPath("missing.db")), false);
    } finally {
      cleanup(plain, blob);
    }
  });
});

// =============================================================================
// prepareDatabase
// =============================================================================
describe("prepareDatabase", () => {
  test("returns null when keyBuf is null/undefined", async () => {
    const mod = await import(_cacheBust());
    assert.strictEqual(mod.prepareDatabase("/tmp/test.db", null), null);
    assert.strictEqual(mod.prepareDatabase("/tmp/test.db", undefined), null);
  });

  test("decrypts an existing encrypted database", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    const mod = await import(_cacheBust());
    const key = Buffer.alloc(32, 0x42);

    // We need an encrypted file at the source path.
    // Since encrypt/decrypt are internal, we create one by writing a plaintext
    // SQLite header file, then calling prepareDatabase with key — it detects
    // plaintext, encrypts in place, then decrypts to temp.
    const dbPath = tmpPath("decrypt-roundtrip.db");
    const sqliteData = Buffer.concat([
      Buffer.from("SQLite format 3\0"),
      Buffer.from("decrypt-test-content"),
    ]);

    try {
      writeFileSync(dbPath, sqliteData);

      const tempPath = mod.prepareDatabase(dbPath, key);
      assert.ok(typeof tempPath === "string", "should return a temp path");
      assert.ok(tempPath.includes("aperio-db-"), "path should contain aperio prefix");

      // Original file should now be encrypted
      const raw = readFileSync(dbPath);
      const magic = raw.toString("utf8", 0, 16);
      assert.notStrictEqual(magic, "SQLite format 3\0", "file should be encrypted");

      // Temp file should be valid SQLite
      const decrypted = readFileSync(tempPath);
      assert.strictEqual(
        decrypted.toString("utf8", 0, 16), "SQLite format 3\0",
        "temp file should have SQLite header"
      );

      cleanup(tempPath, tempPath + "-wal", tempPath + "-shm", tempPath + "-journal");
    } finally {
      cleanup(dbPath);
    }
  });

  test("migrates a plaintext database to encrypted storage", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    const mod = await import(_cacheBust());
    const key = Buffer.alloc(32, 0x42);

    const dbPath = tmpPath("migrate-plain.db");
    const plaintext = Buffer.concat([
      Buffer.from("SQLite format 3\0"),
      Buffer.from("existing plaintext database content for migration test"),
    ]);

    try {
      writeFileSync(dbPath, plaintext);

      const tempPath = mod.prepareDatabase(dbPath, key);
      assert.ok(typeof tempPath === "string", "should return temp path");

      // Original should now be encrypted
      const after = readFileSync(dbPath);
      assert.notStrictEqual(
        after.toString("utf8", 0, 16), "SQLite format 3\0",
        "original should be encrypted after migration"
      );

      cleanup(tempPath, tempPath + "-wal", tempPath + "-shm", tempPath + "-journal");
    } finally {
      cleanup(dbPath);
    }
  });

  test("starts fresh when no file exists", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    const mod = await import(_cacheBust());
    const missingPath = join(tmpdir(), "aperio-enc-nonexistent-" + Date.now() + ".db");

    const tempPath = mod.prepareDatabase(missingPath, Buffer.alloc(32, 0x42));
    assert.ok(typeof tempPath === "string", "should return temp path for fresh start");
    assert.ok(!existsSync(missingPath), "no source file created for fresh start");
  });

  // P1 review finding: the legacy temp-path scheme only encoded 6 bytes of
  // dbPath, so unrelated databases routinely share the exact same legacy
  // name (any two paths under the same OS tmp dir do). A file found there
  // therefore can NOT be safely attributed to any one dbPath — merging it
  // into encPath (an earlier version of this fix did exactly that) risks
  // silently overwriting an unrelated database with someone else's data.
  //
  // (The companion "retains the file when the quarantine move itself fails"
  // case — read quarantineAmbiguousLegacyTemp's try/catch — is verified by
  // code inspection rather than an automated test here: reliably forcing a
  // renameSync failure requires mocking node:fs's OWN renameSync export, and
  // Node's builtin ESM named exports are resolved once per process the first
  // time anything imports them — by the time this test runs, 'node:fs' has
  // already been imported elsewhere, so a later reassignment is not visible
  // to db/encrypt.js's own `import { renameSync } from 'node:fs'` binding.
  // A test that only sometimes catches this, depending on unrelated import
  // order elsewhere in the suite, is worse than no automated test.)
  test("quarantines (never merges) an ambiguous legacy temp file rather than risking cross-database corruption", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    const mod = await import(_cacheBust());
    const key = Buffer.alloc(32, 0x77);

    const dbPathB = tmpPath("legacy-quarantine-b.db");
    // The OLD getTempPath formula: first 6 bytes of the raw path, hex-encoded.
    // dbPathB shares it with every other tmpPath() call (same OS tmp dir
    // prefix) — exactly the ambiguity this test exercises.
    const legacyHash = Buffer.from(dbPathB).toString("hex").slice(0, 12);
    const legacyTempPath = join(tmpdir(), `aperio-db-${legacyHash}.sqlite`);
    const legacyContent = Buffer.concat([
      Buffer.from("SQLite format 3\0"),
      Buffer.from("uncommitted writes from an unclean shutdown, owner unknown"),
    ]);
    // dbPathB's own, genuinely pre-existing plaintext content (about to be
    // migrated to encrypted storage) — distinct from the legacy content, so
    // a wrongful merge into dbPathB would be directly observable.
    const bOwnContent = Buffer.concat([
      Buffer.from("SQLite format 3\0"),
      Buffer.from("dbPathB's own real, unrelated content"),
    ]);

    const before = new Set(readdirSync(tmpdir()));
    let tempPathB;
    try {
      writeFileSync(dbPathB, bOwnContent);
      writeFileSync(legacyTempPath, legacyContent);

      tempPathB = mod.prepareDatabase(dbPathB, key);
      const bContent = readFileSync(tempPathB);
      assert.ok(bContent.equals(bOwnContent), "dbPathB must decrypt to its own real content");
      assert.ok(!bContent.equals(legacyContent), "an unrelated/unattributable database must never receive the ambiguous legacy file's content");

      assert.ok(!existsSync(legacyTempPath), "the ambiguous legacy path itself must be vacated (moved, not left in place)");

      const quarantined = readdirSync(tmpdir()).filter((f) => !before.has(f) && f.startsWith("aperio-legacy-recovery-"));
      assert.strictEqual(quarantined.length, 1, "exactly one quarantine file should appear");
      const quarantinedContent = readFileSync(join(tmpdir(), quarantined[0]));
      assert.ok(quarantinedContent.equals(legacyContent), "the quarantined file must preserve the original legacy content untouched — it may still be some OTHER database's real crash data");
      cleanup(join(tmpdir(), quarantined[0]));
    } finally {
      cleanup(dbPathB, legacyTempPath);
      if (tempPathB) cleanup(tempPathB, tempPathB + "-wal", tempPathB + "-shm", tempPathB + "-journal");
    }
  });
});

// =============================================================================
// finalizeDatabase
// =============================================================================
describe("finalizeDatabase", () => {
  test("does nothing when keyBuf is null", async () => {
    const mod = await import(_cacheBust());
    const dbPath = tmpPath("finalize-null.db");
    const tempPath = tmpPath("finalize-null-temp.db");

    try {
      writeFileSync(tempPath, "temp data");
      mod.finalizeDatabase(dbPath, tempPath, null);
      assert.ok(existsSync(tempPath), "temp file should remain when keyBuf is null");
    } finally {
      cleanup(dbPath, tempPath);
    }
  });

  test("encrypts temp file to target path and cleans up", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    const mod = await import(_cacheBust());
    const key = Buffer.alloc(32, 0x42);
    const dbPath = tmpPath("finalize-target.db");
    const tempPath = tmpPath("finalize-temp.db");

    try {
      writeFileSync(tempPath, "SQLite format 3\0temporary data for finalization");
      assert.ok(existsSync(tempPath), "temp file should exist before finalization");

      mod.finalizeDatabase(dbPath, tempPath, key);

      assert.ok(!existsSync(tempPath), "temp file should be removed after finalization");
      assert.ok(existsSync(dbPath), "target encrypted file should exist");
    } finally {
      cleanup(dbPath, tempPath, tempPath + "-wal", tempPath + "-shm", tempPath + "-journal");
    }
  });

  test("handles missing temp file gracefully", async () => {
    const mod = await import(_cacheBust());
    const missingPath = join(tmpdir(), "aperio-nonexistent-" + Date.now());
    mod.finalizeDatabase("/tmp/target.db", missingPath, Buffer.alloc(32, 0x42));
    // Should not throw
  });
});

describe("a save that does not finish", () => {
  const key = Buffer.alloc(32, 0x42);
  let root;
  let mod;
  let dbPath;

  beforeEach(async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    root = mkdtempSync(join(tmpdir(), "aperio-enc-save-"));
    dbPath = join(root, "aperio.db");
    mod = await import(_cacheBust());
  });

  afterEach(() => {
    const copy = mod.workingCopyPath(dbPath);
    cleanup(copy, copy + "-journal", copy + "-wal", copy + "-shm");
    rmSync(root, { recursive: true, force: true });
  });

  const writeRow = (path, value) => {
    const db = new Database(path);
    db.exec("CREATE TABLE IF NOT EXISTS t (v TEXT)");
    db.prepare("INSERT INTO t VALUES (?)").run(value);
    db.close();
  };
  const rows = (path) => {
    const db = new Database(path, { readonly: true });
    try { return db.prepare("SELECT v FROM t ORDER BY rowid").pluck().all(); } finally { db.close(); }
  };
  const openSaved = () => mod.prepareDatabase(dbPath, key);
  const saveOneRow = () => {
    const copy = openSaved();
    writeRow(copy, "saved");
    mod.finalizeDatabase(dbPath, copy, key);
  };

  test("a failed save keeps the working copy and the old file", () => {
    saveOneRow();
    const before = readFileSync(dbPath);
    const copy = openSaved();
    writeRow(copy, "new");

    assert.throws(() => mod.finalizeDatabase(join(root, "missing-folder", "aperio.db"), copy, key));

    assert.deepEqual(rows(copy), ["saved", "new"]);
    assert.ok(readFileSync(dbPath).equals(before));
    assert.deepEqual(rows(openSaved()), ["saved", "new"]);
  });

  test("a save replaces the file in one step and leaves no extra files", () => {
    saveOneRow();
    const first = statSync(dbPath).ino;
    const copy = openSaved();
    mod.finalizeDatabase(dbPath, copy, key);
    assert.notEqual(statSync(dbPath).ino, first);
    assert.deepEqual(readdirSync(root), ["aperio.db"]);
  });

  test("a damaged main file does not delete the working copy", () => {
    saveOneRow();
    const copy = openSaved();
    writeRow(copy, "new");
    utimesSync(copy, new Date(0), new Date(0));
    writeFileSync(dbPath, readFileSync(dbPath).subarray(0, 100));

    assert.throws(openSaved);
    assert.deepEqual(rows(copy), ["saved", "new"]);
  });

  test("a stop in the middle of a write is rolled back, not saved as damage", () => {
    saveOneRow();
    const copy = openSaved();
    const script = `
      const db = new (require("better-sqlite3"))(process.argv[1]);
      db.pragma("journal_mode = DELETE");
      db.pragma("cache_size = 2");
      db.exec("BEGIN");
      const add = db.prepare("INSERT INTO t VALUES (?)");
      for (let i = 0; i < 2000; i++) add.run("x".repeat(500));
      db.exec("COMMIT; BEGIN");
      db.exec("UPDATE t SET v = 'half' || v || 'half'");
      process.kill(process.pid, "SIGKILL");
    `;
    require("node:child_process").spawnSync(process.execPath, ["-e", script, copy], { cwd: process.cwd() });
    assert.ok(existsSync(copy + "-journal"), "the stopped write must leave its journal");

    const recovered = openSaved();
    const db = new Database(recovered, { readonly: true });
    assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
    db.close();
    const kept = rows(recovered);
    assert.equal(kept.length, 2001);
    assert.equal(kept.filter((v) => v.startsWith("half")).length, 0);
  });

  test("a damaged working copy is set aside and the main file is used", () => {
    saveOneRow();
    const copy = openSaved();
    writeFileSync(copy, "SQLite format 3\0 but the rest is broken");
    const later = new Date(Date.now() + 5000);
    utimesSync(copy, later, later);
    const before = new Set(readdirSync(tmpdir()));

    assert.deepEqual(rows(openSaved()), ["saved"]);
    const aside = readdirSync(tmpdir()).filter((f) => !before.has(f) && f.startsWith("aperio-damaged-"));
    assert.equal(aside.length, 1);
    cleanup(join(tmpdir(), aside[0]));
  });

  test("the first encrypted start keeps writes that are only in the WAL file", () => {
    const script = `
      const db = new (require("better-sqlite3"))(process.argv[1]);
      db.pragma("journal_mode = WAL");
      db.exec("CREATE TABLE t (v TEXT)");
      db.pragma("wal_checkpoint(TRUNCATE)");
      db.exec("INSERT INTO t VALUES ('only in the WAL')");
      process.kill(process.pid, "SIGKILL");
    `;
    require("node:child_process").spawnSync(process.execPath, ["-e", script, dbPath], { cwd: process.cwd() });
    assert.ok(statSync(dbPath + "-wal").size > 0);

    const copy = openSaved();
    const db = new Database(copy);
    db.pragma("journal_mode = DELETE");
    db.close();
    assert.deepEqual(rows(copy), ["only in the WAL"]);
    assert.deepEqual(readdirSync(root), ["aperio.db"]);
  });
});

// =============================================================================
// prepareDatabase + finalizeDatabase integration (full round-trip)
// =============================================================================
describe("full encrypt/decrypt round-trip", () => {
  test("prepare → finalize encrypt-decrypt-encrypt round-trips", async () => {
    process.env.APERIO_DB_ENCRYPT = "1";
    const mod = await import(_cacheBust());
    const key = Buffer.alloc(32, 0x99);

    // 1. Start with a plaintext SQLite file
    const dbPath = tmpPath("roundtrip.db");
    const plaintext = Buffer.concat([
      Buffer.from("SQLite format 3\0"),
      Buffer.from("Round-trip test content"),
    ]);

    try {
      writeFileSync(dbPath, plaintext);

      // 2. prepareDatabase encrypts the plaintext and returns a temp decrypted copy
      const tempPath = mod.prepareDatabase(dbPath, key);
      assert.ok(typeof tempPath === "string", "prepare should succeed");

      // The temp file should have the original plaintext
      const decrypted = readFileSync(tempPath);
      assert.ok(decrypted.equals(plaintext), "temp file should match original plaintext");

      // The source file should now be encrypted
      const encrypted = readFileSync(dbPath);
      assert.ok(!encrypted.equals(plaintext), "source should be encrypted");

      // 3. finalizeDatabase encrypts the temp back to source and cleans up
      mod.finalizeDatabase(dbPath, tempPath, key);
      assert.ok(!existsSync(tempPath), "temp should be cleaned up after finalize");

      // Source should still exist and be encrypted
      assert.ok(existsSync(dbPath), "source should exist after finalize");
      const reEncrypted = readFileSync(dbPath);
      assert.ok(!reEncrypted.equals(plaintext), "source should remain encrypted after finalize");

      cleanup(tempPath, tempPath + "-wal", tempPath + "-shm", tempPath + "-journal");
    } finally {
      cleanup(dbPath);
    }
  });
});
