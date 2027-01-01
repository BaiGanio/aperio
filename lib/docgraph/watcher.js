import path from 'path';
import { indexRepo, indexFile, removeFile, sweepMissing, isDocgraphAvailable, listPendingEmbeddings, listRepoRoots, SKIP_DIRS, INDEXABLE_EXTS } from './indexer.js';
import { createChunkEmbeddingQueue } from './chunk-embedding-queue.js';
import * as status from './status.js';
import { createGraphWatcher } from '../helpers/graphWatcher.js';

export const { hasSkippedSegment, isIndexable, openChokidarWatcher, startWatcher, startAllWatchers, cancelStart } = createGraphWatcher({
  kind: 'docgraph',
  debounceMs: 400,
  stabilityThresholdMs: 150,
  skipDirs: SKIP_DIRS,
  acceptsFile: (absPath) => INDEXABLE_EXTS.has(path.extname(absPath).slice(1).toLowerCase()),
  storeNoun: 'document store',
  rowNoun: 'document',
  status,
  deps: {
    isAvailable: isDocgraphAvailable,
    listRepoRoots,
    createEmbeddingQueue: createChunkEmbeddingQueue,
    indexRepo,
    listPendingEmbeddings,
    sweepMissing,
    indexFile,
    removeFile,
  },
});
