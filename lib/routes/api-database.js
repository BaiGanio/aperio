// lib/routes/api-database.js
// CRUD + test-connection for the database tool's named connections (issue #170).
// Connections live DB-backed in the settings store under `db.connections`;
// passwords are field-encrypted by the registry on save and never returned to
// the client. The built-in `aperio` connection is implicit and not editable.

import express from "express";
import logger from "../helpers/logger.js";
import {
  SETTINGS_KEY, BUILTIN_NAME, listConnections, saveConnections, testConnectionConfig, getDriver,
} from "../db-connect/registry.js";
import { createSampleDatabase, deleteSampleDatabase } from "../db-connect/sample-db.js";
import { decryptSecret } from "../db-connect/secrets.js";
import { EXTRACTION_CONNECTION, isManagedExtractionFile, deleteExtractionFile } from "../db-connect/extraction.js";

const NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;
const ENGINES = new Set(["sqlite", "postgres", "mysql", "mssql"]);

// Quote a table identifier for the SELECT in the browser routes. The name is
// always validated against listTables() first, so this is belt-and-braces.
const quoteIdent = (engine, name) => {
  const s = String(name);
  if (engine === "mysql") return "`" + s.replace(/`/g, "``") + "`";
  if (engine === "mssql") return "[" + s.replace(/]/g, "]]") + "]";
  return '"' + s.replace(/"/g, '""') + '"'; // sqlite, postgres
};

// `list` is the current settings row, needed for the grandfather check below.
// Defaults to [] so callers that don't have it yet (none currently do) still
// get a safe, conservative validate().
function validate(conn, list = []) {
  if (!conn || typeof conn !== "object") return "connection body is required";
  if (!NAME_RE.test(conn.name || "")) return "name must be 1–40 chars: letters, digits, '-' or '_'";
  if (conn.name.toLowerCase() === BUILTIN_NAME) return `"${BUILTIN_NAME}" is a reserved built-in connection name`;
  if (conn.name.toLowerCase() === EXTRACTION_CONNECTION) {
    // Grandfather clause (P2 review finding): a connection literally named
    // "extraction" that was configured before that name became reserved must
    // still be editable — this save is an update to that SAME pre-existing
    // row (POST upserts by name, so there is never a second, distinct row
    // competing for it), not a fresh claim on the reserved name. It still
    // cannot become the self-provisioned destination while it holds the
    // name; the /rename endpoint below is how the user frees it up.
    const existing = list.find((c) => c.name?.toLowerCase() === EXTRACTION_CONNECTION);
    if (!existing || existing.provisioned) {
      return `"${EXTRACTION_CONNECTION}" is reserved for the self-provisioned document-extraction database`;
    }
  }
  if (!ENGINES.has(conn.engine)) return "engine must be one of: sqlite, postgres, mysql, mssql";
  if (conn.engine === "sqlite" && !conn.file) return "sqlite connections need a `file` path";
  if (conn.engine !== "sqlite" && !conn.host) return "server connections need a `host`";
  if (conn.backslashEscapes !== undefined && conn.backslashEscapes !== null && typeof conn.backslashEscapes !== "boolean") {
    return "backslashEscapes must be true, false, or omitted";
  }
  return null;
}

// Keep only the fields a connection of this engine actually uses.
function normalize(conn) {
  const base = { name: conn.name.trim(), engine: conn.engine, readOnly: conn.readOnly !== false };
  if (conn.engine === "sqlite") return { ...base, file: conn.file };
  return {
    ...base,
    host: conn.host,
    port: conn.port ? Number(conn.port) : undefined,
    database: conn.database,
    user: conn.user,
    password: conn.password,
    // Per-connection override for the mysql/postgres backslash-escaping
    // guess in lib/db-connect/placeholders.js — true/false pins it, omitted
    // (undefined here, since we never write the key) keeps today's
    // engine-default behavior. Not meaningful for mssql/sqlite.
    ...((conn.engine === "mysql" || conn.engine === "postgres") && conn.backslashEscapes != null
      ? { backslashEscapes: !!conn.backslashEscapes }
      : {}),
  };
}

function connectionsResponse(masked) {
  return { ok: true, connections: [{ name: BUILTIN_NAME, builtin: true }, ...masked] };
}

async function readSubmittedConnection(store, body) {
  const list = (await store.getSetting(SETTINGS_KEY)) || [];
  const error = validate(body, list);
  if (error) return { error };
  const conn = normalize(body);
  const idx = list.findIndex((c) => c.name.toLowerCase() === conn.name.toLowerCase());
  return { list, conn, idx, stored: idx >= 0 ? list[idx] : null, blankPassword: conn.password == null || conn.password === "" };
}

export function mountDatabaseRoutes(router, { store }) {
  const connectionJson = express.json({ limit: "32kb" });
  // List (masked — no secrets).
  router.get("/database/connections", async (_req, res) => {
    try { res.json({ connections: await listConnections(store) }); }
    catch (err) { logger.error("GET /api/database/connections", err); res.status(500).json({ error: err.message }); }
  });

  router.post("/database/connections", connectionJson, async (req, res) => {
    try {
      const submitted = await readSubmittedConnection(store, req.body);
      if (submitted.error) return res.status(400).json({ error: submitted.error });
      const { list, conn, idx, stored } = submitted;
      if (submitted.blankPassword && stored?.password) conn.password = stored.password;
      if (idx >= 0) list[idx] = conn; else list.push(conn);

      res.json(connectionsResponse(await saveConnections(store, list)));
    } catch (err) {
      logger.error("POST /api/database/connections", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.post("/database/connections/:name/rename", express.json({ limit: "1kb" }), async (req, res) => {
    try {
      const oldName = req.params.name.toLowerCase();
      if (oldName === BUILTIN_NAME) return res.status(400).json({ error: "the built-in `aperio` connection cannot be renamed" });

      const newName = String(req.body?.newName || "").trim();
      if (!NAME_RE.test(newName)) return res.status(400).json({ error: "name must be 1–40 chars: letters, digits, '-' or '_'" });
      if (newName.toLowerCase() === BUILTIN_NAME) return res.status(400).json({ error: `"${BUILTIN_NAME}" is a reserved built-in connection name` });
      if (newName.toLowerCase() === EXTRACTION_CONNECTION) return res.status(400).json({ error: `"${EXTRACTION_CONNECTION}" is reserved for the self-provisioned document-extraction database` });

      const list = (await store.getSetting(SETTINGS_KEY)) || [];
      const idx = list.findIndex((c) => c.name.toLowerCase() === oldName);
      if (idx < 0) return res.status(404).json({ error: "connection not found" });
      if (list[idx].provisioned) return res.status(400).json({ error: "the managed extraction connection cannot be renamed" });
      if (list.some((c, i) => i !== idx && c.name.toLowerCase() === newName.toLowerCase())) {
        return res.status(400).json({ error: `a connection named "${newName}" already exists` });
      }

      list[idx] = { ...list[idx], name: newName };
      res.json(connectionsResponse(await saveConnections(store, list)));
    } catch (err) {
      logger.error("POST /api/database/connections/:name/rename", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.delete("/database/connections/:name", async (req, res) => {
    try {
      const name = req.params.name.toLowerCase();
      if (name === BUILTIN_NAME) return res.status(400).json({ error: "the built-in `aperio` connection cannot be deleted" });
      const list = (await store.getSetting(SETTINGS_KEY)) || [];
      const removed = list.find((c) => c.name.toLowerCase() === name);
      if (!removed) return res.status(404).json({ error: "connection not found" });
      if (removed.provisioned && isManagedExtractionFile(removed, store)) await deleteExtractionFile(removed.file);
      const next = list.filter((c) => c.name.toLowerCase() !== name);
      await saveConnections(store, next);
      res.json({ ok: true });
    } catch (err) {
      logger.error("DELETE /api/database/connections/:name", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.post("/database/sample", async (_req, res) => {
    try {
      res.json(connectionsResponse(await createSampleDatabase(store)));
    } catch (err) {
      logger.error("POST /api/database/sample", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.delete("/database/sample", async (_req, res) => {
    try {
      await deleteSampleDatabase(store);
      res.json({ ok: true });
    } catch (err) {
      logger.error("DELETE /api/database/sample", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.post("/database/connections/test", connectionJson, async (req, res) => {
    try {
      const { error, conn, stored, blankPassword } = await readSubmittedConnection(store, req.body);
      if (error) return res.status(400).json({ error });
      if (blankPassword && stored?.password) conn.password = decryptSecret(stored.password);
      const result = await testConnectionConfig(conn);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // ── Read-only browser for an arbitrary connection ───────────────────────────
  // Lets the Database panel show the tables of any connection (e.g. the sample
  // shop), not just Aperio's own store. Always read-only: rows are fetched via
  // the driver's runRead, so even a writable connection can't be mutated here.

  // List a connection's tables (names only — cheap on any engine).
  router.get("/database/:name/tables", async (req, res) => {
    let driver;
    try {
      ({ driver } = await getDriver(store, req.params.name));
      const tables = await driver.listTables();
      res.json({ tables: tables.map((t) => ({ name: t.name, label: t.name, count: null })) });
    } catch (err) {
      res.status(err.userFacing ? 400 : 500).json({ error: err.message });
    } finally {
      await driver?.close?.();
    }
  });

  // Read the rows of one table from a connection (validated against listTables).
  router.get("/database/:name/table/:table", async (req, res) => {
    let driver;
    try {
      let engine;
      ({ driver, engine } = await getDriver(store, req.params.name));
      const match = (await driver.listTables())
        .find((t) => t.name.toLowerCase() === req.params.table.toLowerCase());
      if (!match) return res.status(400).json({ error: `Unknown table "${req.params.table}"` });
      const { columns, rows } = await driver.runRead(`SELECT * FROM ${quoteIdent(engine, match.name)}`, [], 500);
      res.json({ columns, rows });
    } catch (err) {
      res.status(err.userFacing ? 400 : 500).json({ error: err.message });
    } finally {
      await driver?.close?.();
    }
  });
}
