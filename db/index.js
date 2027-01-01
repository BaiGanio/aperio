// db/index.js
// Resolves which storage backend to use at startup.
//
// Resolution order:
//   1. DB_BACKEND env var — 'postgres' | 'sqlite'   (explicit, never replaced)
//   2. Auto-detect       — ping Docker; Postgres if reachable, else SQLite
//   3. Safety fallback   — SQLite, only after an auto-detected Postgres fails

import { spawnSync } from "child_process";
import { PostgresStore } from './postgres.js';
import { SqliteStore }   from './sqlite.js';
import logger, { logError } from '../lib/helpers/logger.js';
import { ConfigError } from '../lib/config-resolver.js';

const SUPPORTED = new Set(['postgres', 'sqlite']);

const POSTGRES_WAIT_MS = 30_000;
const POSTGRES_RETRY_MS = 1000;
const NOT_READY_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', '57P01', '57P03',
]);

let instance = null;
let initializationPromise = null;

async function initBackend(backend) {
  if (backend === 'postgres') {
    const store = await PostgresStore.init();
    logger.info('✅ Connected to Aperio database (Postgres)');
    return store;
  }
  const store = await SqliteStore.init();
  logger.info('✅ Connected to Aperio database (SQLite + sqlite-vec)');
  return store;
}

const isNotReady = (err) => NOT_READY_CODES.has(err.code) || /connection terminated/i.test(err.message);

async function waitForPostgres() {
  const deadline = Date.now() + POSTGRES_WAIT_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      return await initBackend('postgres');
    } catch (err) {
      if (!isNotReady(err) || Date.now() >= deadline) {
        throw new ConfigError(
          `DB_BACKEND=postgres is set, but Postgres does not work: ${err.message || err.code}. ` +
          'Aperio did not start, so that no memory goes to a different database. ' +
          'Fix Postgres and start Aperio again, or set DB_BACKEND=sqlite to use the local file.'
        );
      }
      if (attempt === 1) logger.warn(`[aperio:db] Postgres is not ready (${err.code ?? err.message}) — trying again for ${POSTGRES_WAIT_MS / 1000} s`);
      await new Promise(resolve => setTimeout(resolve, POSTGRES_RETRY_MS));
    }
  }
}

async function openBackend() {
  const backend = resolveBackend();
  if (backend !== 'postgres') return initBackend(backend);
  if (explicitBackend() === 'postgres') return waitForPostgres();
  try {
    return await initBackend('postgres');
  } catch (err) {
    logError('[aperio:db] Postgres failed — falling back to SQLite', err);
    return initBackend('sqlite');
  }
}

async function hydrateRuntimeCatalogs(store) {
  const { hydrateModelFacts } = await import('../lib/providers/model-facts.js');
  await hydrateModelFacts(store);
  return store;
}

export async function getStore() {
  if (instance) return instance;
  if (initializationPromise) return initializationPromise;

  initializationPromise = (async () => {
    instance = await hydrateRuntimeCatalogs(await openBackend());
    return instance;
  })();
  initializationPromise.catch(() => { initializationPromise = null; });

  return initializationPromise;
}

export async function closeOpenStore() {
  await instance?.close?.();
}

export function isDockerAvailable() {
  try {
    const result = spawnSync("docker", ["info"], {
      timeout: 2000,
      stdio: "pipe",
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

function isPostgresContainerRunning() {
  try {
    const result = spawnSync("docker", [
      "ps", "--filter", "name=aperio_db",
      "--filter", "status=running",
      "--format", "{{.Names}}"
    ], { timeout: 2000, stdio: "pipe" });
    return result.status === 0 && result.stdout.toString().trim() === 'aperio_db';
  } catch {
    return false;
  }
}

const explicitBackend = () => process.env.DB_BACKEND?.toLowerCase();

function resolveBackend() {
  const explicit = explicitBackend();

  if (explicit && SUPPORTED.has(explicit)) {
    logger.info(`[aperio:db] Backend set via DB_BACKEND: ${explicit}`);
    return explicit;
  }
  if (explicit) {
    // A typo'd/unsupported value shouldn't silently connect to a Postgres the
    // user never configured just because Docker happens to be up. Fall back to
    // the zero-config safe default (SQLite) rather than auto-detecting.
    logger.warn(`[aperio:db] Unknown DB_BACKEND "${explicit}" — falling back to SQLite (supported: ${[...SUPPORTED].join(', ')})`);
    return 'sqlite';
  }

  if (isDockerAvailable()) {
    if (isPostgresContainerRunning()) {
      logger.info('[aperio:db] Docker + aperio_db container running → using Postgres (pgvector)');
      return 'postgres';
    }
    logger.info('[aperio:db] Docker detected but aperio_db container not running → using SQLite (run `docker compose -f docker/docker-compose.yml --env-file .env up -d` to use Postgres)');
    return 'sqlite';
  }

  // Default to SQLite — zero-config, single file, full feature parity with
  // Postgres including codegraph.
  logger.info('[aperio:db] Using SQLite (zero-config; single-file DB)');
  return 'sqlite';
}

export async function createVectorStore() {
  return hydrateRuntimeCatalogs(await initBackend(resolveBackend()));
}
