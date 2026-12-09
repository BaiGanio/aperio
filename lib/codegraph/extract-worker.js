// lib/codegraph/extract-worker.js
// Worker-thread entry for codegraph extraction. See lib/helpers/extractorPool.js
// for why extraction moved off the main thread.
//
// The registry below is closed on purpose: the main thread sends a key, never a
// module path, so this file is the only place that decides what can be loaded.
// Keys match lib/codegraph/indexer.js's pickExtractor().

import { serveExtractors } from '../helpers/extractWorkerHost.js';
import { extract as extractTs } from './extract-ts.js';
import { extract as extractGeneric } from './extract-generic.js';

const EXTRACTORS = {
  ts: extractTs,
  generic: extractGeneric,
};

serveExtractors(EXTRACTORS);
