// lib/codegraph/indexer.js
// Dispatcher: routes to the Postgres or SQLite backend based on the store's
// shape. Real work lives in lib/codegraph/backends/{postgres,sqlite}.js.
//
// JS/TS extraction is shared (extract-ts.js). Walking the filesystem is
// shared (this file). DB writes are backend-specific.

import { stat } from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';
import { extract as extractTs } from './extract-ts.js';
import { extract as extractGeneric, SUPPORTED_EXTS as GENERIC_EXTS } from './extract-generic.js';
import { createGraphDispatcher, gatedInlineOpts } from '../helpers/graphIndexing.js';
import { createExtractorPool, viaWorker } from '../helpers/extractorPool.js';
import * as pgBackend     from './backends/postgres.js';
import * as sqliteBackend from './backends/sqlite.js';

const JS_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']);
export const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out',
  'coverage', '.next', '.cache', 'var', 'trash',
  'bin', 'obj', 'packages', 'vs',
]);

// JS_EXT stays private on purpose. It used to be exported for the watcher's own
// extension check — which is exactly how the two predicates drifted apart
// (S2.2). The watcher now asks pickExtractor() instead.

// Extraction runs on a worker thread so a large or bundle-shaped file cannot
// hold the main thread (issue S2.1). The pool is lazy — it spawns nothing until
// the first file is extracted and terminates the thread once indexing goes
// quiet — and falls back to in-process extraction if the worker is unavailable,
// so `pickExtractor` keeps handing the backends the same `(source, relPath)`
// contract either way.
const extractorPool = createExtractorPool({
  workerUrl: new URL('./extract-worker.js', import.meta.url),
  label: 'codegraph',
});

const extractTsOffThread      = viaWorker(extractorPool, 'ts', extractTs);
const extractGenericOffThread = viaWorker(extractorPool, 'generic', extractGeneric);

/** Terminate the extraction worker. Safe to call when none was ever started. */
export function stopExtractorPool() {
  extractorPool.shutdown();
}

export function pickExtractor(file) {
  const ext = path.extname(file);
  if (JS_EXT.has(ext)) return { fn: extractTsOffThread, lang: ext.slice(1) };
  const bare = ext.slice(1).toLowerCase();
  if (GENERIC_EXTS.has(bare)) return { fn: extractGenericOffThread, lang: bare };
  return null;
}

const dispatcher = createGraphDispatcher({
  graph: 'codegraph',
  pgBackend,
  sqliteBackend,
  walkOptions: {
    skipDirs: SKIP_DIRS,
    rootNoun: 'code',
    toEntry: (full) => {
      const ext = pickExtractor(full);
      return ext && { ext };
    },
  },
  describeCounts: (c) => `${c.changed}/${c.files} files, ${c.symbols} symbols, ${c.edges} edges`,
});

export const { pickBackend, walk, indexRepo, removeFile, listRepoRoots } = dispatcher;
export const isCodegraphAvailable = dispatcher.isAvailable;

export async function indexFile(store, rootPath, relPath, opts = {}) {
  const backend = pickBackend(store);
  if (!backend) throw new Error('codegraph unavailable on this backend');
  const ext = pickExtractor(relPath);
  if (!ext) return { skipped: true, reason: 'unsupported extension' };
  return backend.mod.indexOneFile(store, rootPath, relPath, ext, gatedInlineOpts(store, 'codegraph', opts));
}

export const sweepMissing = (store, rootPath) => dispatcher.sweepMissingFiles(store, rootPath, stat);

export const setSymbolEmbedding = dispatcher.call('setSymbolEmbedding', () => undefined);

export const listPendingEmbeddings = dispatcher.call('listSymbolsWithoutEmbeddings', () => []);

if (process.argv[1] === fileURLToPath(import.meta.url)) await dispatcher.runCli();
