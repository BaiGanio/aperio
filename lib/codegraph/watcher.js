import { indexRepo, indexFile, removeFile, sweepMissing, isCodegraphAvailable, listPendingEmbeddings, listRepoRoots, SKIP_DIRS, pickExtractor } from './indexer.js';
import { createSymbolEmbeddingQueue } from './symbol-embedding-queue.js';
import * as status from './status.js';
import { createGraphWatcher } from '../helpers/graphWatcher.js';

export const { hasSkippedSegment, isIndexable, openChokidarWatcher, startWatcher, startAllWatchers, cancelStart } = createGraphWatcher({
  kind: 'codegraph',
  debounceMs: 250,
  stabilityThresholdMs: 100,
  skipDirs: SKIP_DIRS,
  acceptsFile: (absPath) => Boolean(pickExtractor(absPath)),
  storeNoun: 'graph store',
  rowNoun: 'file',
  status,
  deps: {
    isAvailable: isCodegraphAvailable,
    listRepoRoots,
    createEmbeddingQueue: createSymbolEmbeddingQueue,
    indexRepo,
    listPendingEmbeddings,
    sweepMissing,
    indexFile,
    removeFile,
  },
});
