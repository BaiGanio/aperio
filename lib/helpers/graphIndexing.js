import { readdir } from 'fs/promises';
import path from 'path';
import { isDotName } from './graphBackend.js';
import { gatedEmbedder } from './vecMeta.js';
import { isReadPathAllowed, getAllowlist, loadAllowlist } from '../routes/paths.js';
import logger, { logError } from './logger.js';
import { generateEmbedding as defaultEmbed } from './embeddings.js';

export function makeBackendPicker(pgBackend, sqliteBackend) {
  return (store) => {
    if (store?.pool) return { mod: pgBackend,     kind: 'postgres' };
    if (store?.db)   return { mod: sqliteBackend, kind: 'sqlite'   };
    return null;
  };
}

export function backendCall(pickBackend, method, fallback) {
  return async (store, ...args) => {
    const backend = pickBackend(store);
    return backend ? backend.mod[method](store, ...args) : fallback();
  };
}

export function createGraphDispatcher({ graph, pgBackend, sqliteBackend, walkOptions, describeCounts }) {
  const pickBackend = makeBackendPicker(pgBackend, sqliteBackend);
  const walk = (dir, root = dir) => walkIndexable(dir, root, { label: graph, ...walkOptions });

  async function indexRepo(store, rootPath, { generateEmbedding = defaultEmbed, deferEmbedding = false, onProgress, signal } = {}) {
    const { counts, kind } = await indexRoot(store, rootPath, {
      graph, pickBackend, walk, generateEmbedding, deferEmbedding, onProgress, signal,
    });
    logger.info(
      `[${graph}/${kind}] indexed ${rootPath}: ${describeCounts(counts)}` +
      (counts.skipped ? ` · ${counts.skipped} skipped` : '')
    );
    return counts;
  }

  const call = (method, fallback) => backendCall(pickBackend, method, fallback);
  const listRepos = call('listRepos', () => []);
  const isAvailable = (store) => pickBackend(store) !== null;

  return {
    pickBackend, walk, indexRepo, isAvailable, call,
    removeFile: call('removeOneFile', () => ({ removed: false })),
    listRepoRoots: async (store) => (await listRepos(store)).map((repo) => repo.root_path),
    sweepMissingFiles: call('sweepMissingFiles', () => ({ removed: 0 })),
    runCli: () => runIndexerCli({ graph, isAvailable, indexRepo }),
  };
}

export async function* walkIndexable(dir, root, options) {
  const { skipDirs, toEntry, rootNoun, label } = options;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (dir === root) {
      err.message = `Cannot read ${rootNoun} root ${root}: ${err.message}`;
      throw err;
    }
    logError(`[${label}] walk skip ${dir}`, err);
    return;
  }
  for (const entry of entries) {
    if (isDotName(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue;
      yield* walkIndexable(full, root, options);
    } else if (entry.isFile()) {
      const extra = toEntry(full);
      if (!extra) continue;
      yield { abs: full, rel: path.relative(root, full), ...extra };
    }
  }
}

const ACCESS_CHECK_MS = 1000;

async function* whileAllowed(files, rootPath, assertAllowed, signal) {
  let checkedAt = Date.now();
  for await (const file of files) {
    signal?.throwIfAborted();
    if (Date.now() - checkedAt >= ACCESS_CHECK_MS) {
      await assertAllowed(rootPath);
      checkedAt = Date.now();
    }
    yield file;
  }
}

async function assertIndexAllowed(rootPath) {
  if (await isReadPathAllowed(rootPath)) return;
  throw new Error(
    `Refusing to index ${rootPath} — not within an allowed folder ` +
    `(currently: ${getAllowlist().join(', ')}). Add the folder in Settings and retry.`
  );
}

export async function indexRoot(store, rootPath, { graph, pickBackend, walk, generateEmbedding, deferEmbedding, onProgress, signal }) {
  await assertIndexAllowed(rootPath);
  const backend = pickBackend(store);
  if (!backend) throw new Error(`${graph} requires the Postgres or SQLite backend.`);
  const counts = await backend.mod.indexRepoFiles(store, rootPath, whileAllowed(walk(rootPath), rootPath, assertIndexAllowed, signal), {
    generateEmbedding: gatedEmbedder(store, graph, generateEmbedding),
    deferEmbedding, onProgress,
  });
  return { counts, kind: backend.kind };
}

export function gatedInlineOpts(store, graph, opts) {
  return {
    ...opts,
    ...(opts.embedInlineFn && { embedInlineFn: gatedEmbedder(store, graph, opts.embedInlineFn) }),
  };
}

export async function runIndexerCli({ graph, isAvailable, indexRepo }) {
  const { config } = await import('dotenv');
  config();
  const { getStore } = await import('../../db/index.js');
  const store = await getStore();
  await loadAllowlist(store);
  if (!isAvailable(store)) {
    console.error(
      `${graph} requires Postgres or SQLite, but the current store has neither handle.\n` +
      `Set DB_BACKEND=sqlite (zero-config) or DB_BACKEND=postgres and re-run.`
    );
    process.exit(2);
  }
  const root = path.resolve(process.argv[2] ?? '.');
  let exitCode = 0;
  try {
    const counts = await indexRepo(store, root);
    console.log(JSON.stringify(counts, null, 2));
  } catch (err) {
    logError(`[${graph}] CLI indexRepo failed`, err, { root });
    console.error(`\nFAILED: ${err.message}\nSee var/logs/error-*.log for the full stack trace.`);
    exitCode = 1;
  } finally {
    await store.close?.().catch(() => {});
    process.exit(exitCode);
  }
}
