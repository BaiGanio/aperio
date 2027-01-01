import chokidar from 'chokidar';
import path from 'path';
import { generateEmbedding } from './embeddings.js';
import { REFUSED, isDotName } from './graphBackend.js';
import { pendingStoreNames } from './vecMeta.js';
import { isReadPathAllowed } from '../routes/paths.js';
import logger, { logError } from './logger.js';

export const INDEX_STOPPED = 'INDEX_STOPPED';

function isPermissionError(err) {
  return err?.code === 'EPERM' || err?.code === 'EACCES';
}

function actionablePermissionError(rootPath, cause) {
  const macHelp = process.platform === 'darwin'
    ? ' In macOS System Settings → Privacy & Security, grant Files and Folders (or Full Disk Access) to the app that launches Aperio, then restart Aperio.'
    : ' Grant the Aperio process read/watch permission for this directory, then restart Aperio.';
  const error = new Error(`Filesystem permission denied while watching ${rootPath}.${macHelp}`);
  error.code = cause?.code ?? 'EPERM';
  error.cause = cause;
  return error;
}

async function waitUntilReady(watcher) {
  try {
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        watcher.off('ready', onReady);
        watcher.off('error', onError);
      };
      const onReady = () => { cleanup(); resolve(); };
      const onError = (err) => { cleanup(); reject(err); };
      watcher.once('ready', onReady);
      watcher.once('error', onError);
    });
    return watcher;
  } catch (err) {
    await watcher.close().catch(() => {});
    throw err;
  }
}

export function hasSkippedSegment(skipDirs, rootPath, absPath) {
  const relPath = path.relative(rootPath, absPath);
  return relPath.split(path.sep).some((part) => isDotName(part) || skipDirs.has(part));
}

export function outermostRoots(roots) {
  return roots.filter((r) => !roots.some((other) => other !== r && r.startsWith(other + path.sep)));
}

export function createGraphWatcher({ kind, debounceMs, stabilityThresholdMs, skipDirs, acceptsFile, storeNoun, rowNoun, status, deps }) {
  const skipped = (rootPath, absPath) => hasSkippedSegment(skipDirs, rootPath, absPath);
  const isIndexable = (rootPath, absPath) => acceptsFile(absPath) && !skipped(rootPath, absPath);

  async function openChokidarWatcher(rootPath, options, { watch = chokidar.watch } = {}) {
    try {
      const watcher = await waitUntilReady(watch(rootPath, options));
      return { watcher, mode: 'native' };
    } catch (err) {
      if (!isPermissionError(err)) throw err;
      logger.warn(`[${kind}] native watcher denied for ${rootPath}; retrying with polling`);
      try {
        const watcher = await waitUntilReady(watch(rootPath, { ...options, usePolling: true }));
        return { watcher, mode: 'polling' };
      } catch (pollErr) {
        if (isPermissionError(pollErr)) throw actionablePermissionError(rootPath, pollErr);
        throw pollErr;
      }
    }
  }

  const starting = new Map();

  async function queueBulkEmbeddings(d, store, rootPath, rootAlreadyKnown, embedQueue, signal) {
    const { pending: bulkPending, ...counts } = await d.indexRepo(store, rootPath, {
      deferEmbedding: true,
      signal,
      onProgress: (progress) => status.markRootProgress(rootPath, progress),
    });
    const deferredToReindex = rootAlreadyKnown && (await d.pendingStoreNames(store)).has(kind);
    if (deferredToReindex) return counts;
    if (bulkPending?.length) embedQueue.enqueueMany(bulkPending);
    const stillPending = await d.listPendingEmbeddings(store, rootPath);
    if (stillPending.length) embedQueue.enqueueMany(stillPending);
    return counts;
  }

  async function startWatcher(store, rootPath, events, overrides = {}) {
    const controller = new AbortController();
    const { promise: ended, resolve: markEnded } = Promise.withResolvers();
    const job = { controller, ended };
    starting.set(rootPath, job);
    try {
      return await openWatcher(store, rootPath, events, overrides, controller.signal);
    } catch (err) {
      if (controller.signal.aborted) status.removeRoot(rootPath);
      throw err;
    } finally {
      if (starting.get(rootPath) === job) starting.delete(rootPath);
      markEnded();
    }
  }

  async function cancelStart(rootPath) {
    const job = starting.get(rootPath);
    if (!job) return false;
    job.controller.abort(Object.assign(new Error(`${kind} indexing of ${rootPath} was stopped`), { code: INDEX_STOPPED }));
    await job.ended;
    return true;
  }

  async function openWatcher(store, rootPath, events, overrides, signal) {
    const d = { isReadPathAllowed, generateEmbedding, pendingStoreNames, openChokidarWatcher, ...deps, ...overrides };
    const assertAllowed = async () => {
      signal.throwIfAborted();
      if (!await d.isReadPathAllowed(rootPath)) {
        throw new Error(`${kind} watcher refused: ${rootPath} not in the allowed-folders list`);
      }
    };
    await assertAllowed();
    if (!d.isAvailable(store)) {
      throw new Error(`${kind} watcher refused: backend has no ${storeNoun}`);
    }

    logger.info(`[${kind}] watcher: initial index of ${rootPath}`);
    status.markRootStarted(rootPath);

    const rootAlreadyKnown = (await d.listRepoRoots(store)).includes(rootPath);
    const embedQueue = d.createEmbeddingQueue({ store, generateEmbedding: d.generateEmbedding });

    let indexCounts;
    try {
      indexCounts = await queueBulkEmbeddings(d, store, rootPath, rootAlreadyKnown, embedQueue, signal);
      await assertAllowed();
    } catch (err) {
      embedQueue.shutdown();
      const startupError = isPermissionError(err) ? actionablePermissionError(rootPath, err) : err;
      if (!signal.aborted) status.markRootError(rootPath, startupError);
      throw startupError;
    }
    const swept = await d.sweepMissing(store, rootPath);
    if (swept.removed) logger.info(`[${kind}] watcher: swept ${swept.removed} stale ${rowNoun} rows`);

    const pending = new Map();
    const schedule = (relPath, op) => {
      clearTimeout(pending.get(relPath));
      pending.set(relPath, setTimeout(async () => {
        pending.delete(relPath);
        try {
          if (op === 'index') {
            if (!await d.isReadPathAllowed(rootPath)) return;
            const r = await d.indexFile(store, rootPath, relPath);
            if (r?.reason === REFUSED) await d.removeFile(store, rootPath, relPath);
            if (r?.pending?.length) embedQueue.enqueueMany(r.pending);
          }
          if (op === 'remove') await d.removeFile(store, rootPath, relPath);
          events?.emit('change', { kind, root: rootPath, relPath, op });
        } catch (err) {
          logError(`[${kind}] watcher ${op} failed`, err, { rootPath, relPath });
        }
      }, debounceMs));
    };

    const watcherOptions = {
      ignored: (p) => p !== rootPath && skipped(rootPath, p),
      ignoreInitial: true,
      followSymlinks: false,
      awaitWriteFinish: { stabilityThreshold: stabilityThresholdMs, pollInterval: 50 },
      persistent: true,
    };

    let watcher, watchMode;
    try {
      ({ watcher, mode: watchMode } = await d.openChokidarWatcher(rootPath, watcherOptions));
      if (signal.aborted) await watcher.close();
      signal.throwIfAborted();
    } catch (err) {
      embedQueue.shutdown();
      if (!signal.aborted) status.markRootError(rootPath, err);
      throw err;
    }

    const onFile = (op) => (abs) => { if (isIndexable(rootPath, abs)) schedule(path.relative(rootPath, abs), op); };
    watcher
      .on('add', onFile('index'))
      .on('change', onFile('index'))
      .on('unlink', onFile('remove'))
      .on('error', (err) => logError(`[${kind}] chokidar error`, err, { rootPath }));

    status.markRootDone(rootPath, indexCounts);
    logger.info(`[${kind}] watcher: live for ${rootPath}${watchMode === 'polling' ? ' (polling fallback)' : ''}`);

    let stopped = false;
    return {
      root: rootPath,
      async stop() {
        if (stopped) return;
        stopped = true;
        for (const t of pending.values()) clearTimeout(t);
        pending.clear();
        embedQueue.shutdown();
        await watcher.close();
      },
    };
  }

  async function startAllWatchers(store, roots, events, onStarted = async () => {}) {
    const handles = [];
    for (const root of outermostRoots(roots)) {
      try {
        const handle = await startWatcher(store, root, events);
        handles.push(handle);
        await onStarted(handle);
      } catch (err) {
        logError(`[${kind}] watcher: failed to start for ${root}`, err);
      }
    }
    status.markAllDone();
    return {
      handles,
      async stop() {
        const results = await Promise.allSettled(handles.map((h) => h.stop()));
        for (const r of results) {
          if (r.status === 'rejected') logError(`[${kind}] watcher stop failed`, r.reason);
        }
      },
    };
  }

  return { hasSkippedSegment: skipped, isIndexable, openChokidarWatcher, startWatcher, startAllWatchers, cancelStart };
}
