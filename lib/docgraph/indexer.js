// lib/docgraph/indexer.js
// Dispatcher for the document graph. Mirrors lib/codegraph/indexer.js: walking
// the filesystem is shared here, DB writes are backend-specific. Only the
// SQLite backend exists in this milestone (Postgres parity is Phase 6).
//
// docgraph indexes human content (Markdown/text in Phase 1–2), explicitly NOT
// code — code files belong to codegraph. The skip list is therefore narrower
// than codegraph's; the extension filter is the real gate.

import { stat } from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';
import { extract as extractMd } from './extract-md.js';
import { extract as extractHtml } from './extract-html.js';
import { extract as extractPdf } from './extract-pdf.js';
import { extract as extractDocx } from './extract-docx.js';
import { extract as extractXlsx } from './extract-xlsx.js';
import { extract as extractPptx } from './extract-pptx.js';
import { extract as extractEml } from './extract-eml.js';
import { createGraphDispatcher, gatedInlineOpts } from '../helpers/graphIndexing.js';
import { createExtractorPool, viaWorker } from '../helpers/extractorPool.js';
import * as sqliteBackend from './backends/sqlite.js';
import * as pgBackend from './backends/postgres.js';

export const SKIP_DIRS = new Set(['.git', 'node_modules', 'trash', 'var', 'coverage']);

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

// Extraction runs on a worker thread so a large document — or a PDF/OOXML
// parse, which is all CPU — cannot hold the main thread (issue S2.1). Lazy:
// nothing is spawned until the first document, the thread is terminated once
// indexing goes quiet, and anything the worker cannot do is extracted
// in-process instead. The `extract(buffer, relPath)` contract is unchanged, so
// the backends do not know the difference.
const extractorPool = createExtractorPool({
  workerUrl: new URL('./extract-worker.js', import.meta.url),
  label: 'docgraph',
});

/** Terminate the extraction worker. Safe to call when none was ever started. */
export function stopExtractorPool() {
  extractorPool.shutdown();
}

// Keys are the worker's registry keys (lib/docgraph/extract-worker.js), not the
// extensions: several extensions share one extractor.
const offThread = (key, fn) => viaWorker(extractorPool, key, fn);
const EXTRACT_MD   = offThread('md', extractMd);
const EXTRACT_HTML = offThread('html', extractHtml);

// extension → { mime, extract }. The single source of truth for what docgraph
// indexes.
const EXTRACTORS = {
  md:       { mime: 'text/markdown', extract: EXTRACT_MD },
  mdx:      { mime: 'text/markdown', extract: EXTRACT_MD },
  markdown: { mime: 'text/markdown', extract: EXTRACT_MD },
  rst:      { mime: 'text/x-rst',    extract: EXTRACT_MD },
  txt:      { mime: 'text/plain',    extract: EXTRACT_MD },
  text:     { mime: 'text/plain',    extract: EXTRACT_MD },
  html:     { mime: 'text/html',     extract: EXTRACT_HTML },
  htm:      { mime: 'text/html',     extract: EXTRACT_HTML },
  pdf:      { mime: 'application/pdf', extract: offThread('pdf',  extractPdf)  },
  docx:     { mime: DOCX_MIME,         extract: offThread('docx', extractDocx) },
  xlsx:     { mime: XLSX_MIME,         extract: offThread('xlsx', extractXlsx) },
  pptx:     { mime: PPTX_MIME,         extract: offThread('pptx', extractPptx) },
  eml:      { mime: 'message/rfc822',  extract: offThread('eml',  extractEml)  },
};

// Extensions docgraph can index — used by the watcher to filter fs events.
export const INDEXABLE_EXTS = new Set(Object.keys(EXTRACTORS));

function pickExtractor(file) {
  const bare = path.extname(file).slice(1).toLowerCase();
  return EXTRACTORS[bare] ?? null;
}

const dispatcher = createGraphDispatcher({
  graph: 'docgraph',
  pgBackend,
  sqliteBackend,
  walkOptions: {
    skipDirs: SKIP_DIRS,
    rootNoun: 'document',
    toEntry: (full) => {
      const picked = pickExtractor(full);
      return picked && { mime: picked.mime, extract: picked.extract };
    },
  },
  describeCounts: (c) => `${c.changed}/${c.docs} docs, ${c.sections} sections, ${c.chunks} chunks`,
});

export const { pickBackend, walk, indexRepo, removeFile, listRepoRoots } = dispatcher;
export const isDocgraphAvailable = dispatcher.isAvailable;

// Matches store.deleteByTagsAndSource's own default batch size — each page
// deleted here becomes exactly one (or a few, if larger) batched purge.
const RECONCILE_PAGE_SIZE = 500;

export async function deleteRepo(store, rootPath) {
  const backend = pickBackend(store);
  if (!backend) return { deleted: false };
  // Paged. deleteDocumentsPage and finalizeRepoDelete each purge their own
  // page's bridge memories in the SAME transaction as the document delete
  // (#360 review round 4, P1 & P2) — a genuine backend failure, in either
  // half, is deliberately NOT caught here: it propagates to the caller as a
  // real error, and because the delete and the purge share one transaction,
  // nothing partial is left behind for it to describe — either a page's
  // documents AND their memories are gone together, or neither is. This
  // also bounds peak memory to one page, not the whole corpus.
  for (;;) {
    const page = await backend.mod.deleteDocumentsPage(store, rootPath, RECONCILE_PAGE_SIZE);
    if (!page.length) break;
    if (page.length < RECONCILE_PAGE_SIZE) break;
  }
  // Finalize atomically rather than a plain repo-row delete (#360 review
  // round 2, P1): a concurrent index operation could add a new document in
  // the gap between the loop above ending and a separate repo-row delete,
  // which that delete's cascade would then remove without ever retiring its
  // bridge memory. finalizeRepoDelete folds one last (unbounded, but by now
  // small) documents-delete, its memory purge, AND the repo-row delete into
  // ONE transaction, so nothing can land in any gap unseen.
  const { deleted } = await backend.mod.finalizeRepoDelete(store, rootPath);
  return { deleted };
}

export async function indexFile(store, rootPath, relPath, opts = {}) {
  const backend = pickBackend(store);
  if (!backend) return { skipped: true, reason: 'no backend' };
  const picked = pickExtractor(relPath);
  if (!picked) return { skipped: true, reason: 'unsupported extension' };
  return backend.mod.indexOneFile(store, rootPath, relPath, {
    mime: picked.mime, extract: picked.extract, ...gatedInlineOpts(store, 'docgraph', opts),
  });
}

export const documentExists = dispatcher.call('documentExists', () => false);

export async function sweepMissing(store, rootPath) {
  const { removed } = await dispatcher.sweepMissingFiles(store, rootPath, stat);
  return { removed };
}

export const setChunkEmbedding = dispatcher.call('setChunkEmbedding', () => undefined);

export const listPendingEmbeddings = dispatcher.call('listChunksWithoutEmbeddings', () => []);

if (process.argv[1] === fileURLToPath(import.meta.url)) await dispatcher.runCli();
