// tests/db/index.test.js
//
// Tests for db/index.js — the store factory / backend resolver.
// The mock pattern is constrained by Node.js limitations:
//   - CJS module namespace properties (spawnSync) cannot be redefined
//   - Direct ESM named exports (logError) cannot be redefined
// We therefore test backend resolution via DB_BACKEND env var, mock
// logger methods (on the default-export object, which IS redefinable),
// and mock the store static methods (on the class, which IS redefinable).

import "#require-box";
import { describe, test, mock, afterEach, before } from "node:test";
import assert from "node:assert/strict";

// ─── Shared mock state ─────────────────────────────────────────────────────
let mockPgInitResult = null;
let mockPgInitThrow = false;
let mockSqliteInitResult = null;
let pgInits = 0;
let sqliteInits = 0;

// ─── Mock logger and store static methods ONCE ─────────────────────────────
before(async () => {
  // Logger methods (on the default-export object) — mock once
  const loggerMod = await import("../../../lib/helpers/logger.js");
  for (const level of ["info", "warn", "error", "debug"]) {
    try { mock.method(loggerMod.default, level, () => {}); } catch { /* ok */ }
  }

  // PostgresStore.init — static method on a class (redefinable)
  const pgMod = await import("../../../db/postgres.js");
  mock.method(pgMod.PostgresStore, "init", async () => {
    pgInits++;
    const failure = typeof mockPgInitThrow === "function" ? mockPgInitThrow(pgInits) : mockPgInitThrow;
    if (failure) throw failure;
    return mockPgInitResult;
  });

  // SqliteStore.init — same pattern
  const sqliteMod = await import("../../../db/sqlite.js");
  mock.method(sqliteMod.SqliteStore, "init", async () => {
    sqliteInits++;
    return mockSqliteInitResult;
  });
});

// ─── Reset state between tests ─────────────────────────────────────────────
afterEach(() => {
  mockPgInitResult = null;
  mockPgInitThrow = false;
  mockSqliteInitResult = null;
  pgInits = 0;
  sqliteInits = 0;
  delete process.env.DB_BACKEND;
});

// ─── Cache-busting import helper ───────────────────────────────────────────
const _cacheBust = () => `../../../db/index.js?t=${Date.now()}_${Math.random().toString(36).slice(2)}`;

// =============================================================================
// isDockerAvailable — verify it exists and is a function
// =============================================================================
describe("isDockerAvailable", () => {
  test("is a function", async () => {
    const { isDockerAvailable } = await import(_cacheBust());
    assert.strictEqual(typeof isDockerAvailable, "function");
  });

  test("returns a boolean", async () => {
    const { isDockerAvailable } = await import(_cacheBust());
    const result = isDockerAvailable();
    assert.strictEqual(typeof result, "boolean");
  });
});

// =============================================================================
// getStore — singleton store factory
// =============================================================================
describe("getStore", () => {
  test("returns a store via SQLite when DB_BACKEND=sqlite", async () => {
    process.env.DB_BACKEND = "sqlite";
    mockSqliteInitResult = { db: {}, _sqlite: true };

    const { getStore } = await import(_cacheBust());
    const store = await getStore();
    assert.ok(store._sqlite);
  });

  test("returns a store via Postgres when DB_BACKEND=postgres", async () => {
    process.env.DB_BACKEND = "postgres";
    mockPgInitResult = { pool: {}, _postgres: true };

    const { getStore } = await import(_cacheBust());
    const store = await getStore();
    assert.ok(store._postgres);
  });

  describe("DB_BACKEND=postgres, and Postgres does not work (F-R4-A01-2)", () => {
    const down = () => Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" });

    async function openStore(t, failure) {
      process.env.DB_BACKEND = "postgres";
      mockPgInitThrow = failure;
      mockPgInitResult = { pool: {}, _postgres: true };
      mockSqliteInitResult = { db: {}, _sqlite: true };
      t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
      const { getStore } = await import(_cacheBust());
      const settle = async () => {
        let outcome = null;
        getStore().then(store => { outcome = { store }; }, err => { outcome = { err }; });
        for (let i = 0; i < 200 && !outcome; i++) {
          await new Promise(resolve => setImmediate(resolve));
          t.mock.timers.tick(1000);
        }
        return outcome;
      };
      return { settle };
    }

    test("tries again while Postgres starts", async (t) => {
      const { settle } = await openStore(t, (n) => (n < 4 ? down() : null));
      assert.ok((await settle()).store._postgres);
      assert.equal(pgInits, 4);
      assert.equal(sqliteInits, 0);
    });

    test("stops with a clear error, and never uses SQLite", async (t) => {
      const { settle } = await openStore(t, down);
      const { err } = await settle();
      assert.equal(err.name, "ConfigError");
      assert.match(err.message, /DB_BACKEND=postgres/);
      assert.match(err.message, /ECONNREFUSED/);
      assert.ok(pgInits > 5);
      assert.equal(sqliteInits, 0);
    });

    test("does not wait when a new try cannot help", async (t) => {
      const { settle } = await openStore(t, () => Object.assign(new Error("password authentication failed"), { code: "28P01" }));
      assert.match((await settle()).err.message, /password authentication failed/);
      assert.equal(pgInits, 1);
      assert.equal(sqliteInits, 0);
    });

    test("a later call tries again", async (t) => {
      const { settle } = await openStore(t, () => new Error("broken"));
      assert.ok((await settle()).err);
      mockPgInitThrow = false;
      assert.ok((await settle()).store._postgres);
    });
  });

  test("returns cached instance on subsequent calls", async (t) => {
    process.env.DB_BACKEND = "sqlite";
    let initCount = 0;
    // Override the sqlite mock with a counting version
    const sqliteMod = await import("../../../db/sqlite.js");
    t.mock.method(sqliteMod.SqliteStore, "init", async () => {
      initCount++;
      return { db: {}, _sqlite: true };
    });

    const { getStore } = await import(_cacheBust());
    const a = await getStore();
    const b = await getStore();
    assert.strictEqual(a, b, "both calls should return the same instance");
    assert.strictEqual(initCount, 1, "init() should only be called once");
  });

  test("resolves the same promise when called concurrently", async (t) => {
    process.env.DB_BACKEND = "sqlite";
    let initCount = 0;
    const sqliteMod = await import("../../../db/sqlite.js");
    t.mock.method(sqliteMod.SqliteStore, "init", async () => {
      initCount++;
      await new Promise(r => setTimeout(r, 5));
      return { db: {}, _sqlite: true };
    });

    const { getStore } = await import(_cacheBust());
    const [a, b] = await Promise.all([getStore(), getStore()]);
    assert.strictEqual(a, b);
    assert.strictEqual(initCount, 1);
  });

  test("does not publish the singleton until runtime catalogs finish hydrating", async () => {
    process.env.DB_BACKEND = "sqlite";
    let releaseHydration;
    let markHydrationStarted;
    const hydrationStarted = new Promise(resolve => { markHydrationStarted = resolve; });
    const hydrationGate = new Promise(resolve => { releaseHydration = resolve; });
    mockSqliteInitResult = {
      db: {},
      _sqlite: true,
      async getModelFacts() {
        markHydrationStarted();
        await hydrationGate;
        return [];
      },
    };

    const { getStore } = await import(_cacheBust());
    const first = getStore();
    await hydrationStarted;

    let secondSettled = false;
    const second = getStore().then(store => {
      secondSettled = true;
      return store;
    });
    await new Promise(resolve => setImmediate(resolve));
    const settledBeforeHydration = secondSettled;
    releaseHydration();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(settledBeforeHydration, false, "concurrent callers must wait for catalog hydration");
    assert.strictEqual(a, b);
  });
});

// =============================================================================
// resolveBackend (tested indirectly through getStore / createVectorStore)
// =============================================================================
describe("resolveBackend", () => {
  test("DB_BACKEND=sqlite chooses sqlite", async () => {
    process.env.DB_BACKEND = "sqlite";
    mockSqliteInitResult = { db: {}, _sqlite: true };

    const { getStore } = await import(_cacheBust());
    const store = await getStore();
    assert.ok(store._sqlite);
  });

  test("DB_BACKEND=postgres chooses postgres", async () => {
    process.env.DB_BACKEND = "postgres";
    mockPgInitResult = { pool: {}, _pg: true };

    const { getStore } = await import(_cacheBust());
    const store = await getStore();
    assert.ok(store._pg);
  });

  test("unknown DB_BACKEND falls back to sqlite", async () => {
    // An unknown/typo'd value is never used verbatim and never auto-detects into
    // Postgres — it falls straight back to the zero-config safe default (SQLite),
    // so this is deterministic regardless of whether Docker is running on the host.
    process.env.DB_BACKEND = "mysql";
    mockSqliteInitResult = { db: {}, _sqlite: true };

    const { getStore } = await import(_cacheBust());
    const store = await getStore();
    assert.ok(store._sqlite, "unknown backend should fall back to sqlite");
  });
});

// =============================================================================
// createVectorStore
// =============================================================================
describe("createVectorStore", () => {
  test("creates a SQLite store when DB_BACKEND=sqlite", async () => {
    process.env.DB_BACKEND = "sqlite";
    mockSqliteInitResult = { db: {}, _sqlite: true };

    const { createVectorStore } = await import(_cacheBust());
    const store = await createVectorStore();
    assert.ok(store._sqlite);
  });

  test("creates a Postgres store when DB_BACKEND=postgres", async () => {
    process.env.DB_BACKEND = "postgres";
    mockPgInitResult = { pool: {}, _pg: true };

    const { createVectorStore } = await import(_cacheBust());
    const store = await createVectorStore();
    assert.ok(store._pg);
  });
});
