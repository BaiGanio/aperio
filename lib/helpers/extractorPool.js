import { Worker } from 'node:worker_threads';
import logger, { logError } from './logger.js';

export const IDLE_TERMINATE_MS = 30_000;
export const MAX_CONSECUTIVE_FAILURES = 3;
export const EXTRACT_TIMEOUT_MS = 60_000;
export const WORKER_MEMORY_MB = 1024;

const failed = (code, message) => ({ ok: false, error: { code, message } });

export function createExtractorPool({
  workerUrl,
  label,
  idleMs = IDLE_TERMINATE_MS,
  timeoutMs = EXTRACT_TIMEOUT_MS,
  memoryMb = WORKER_MEMORY_MB,
  WorkerImpl = Worker,
} = {}) {
  let current = null;
  let active = null;
  let waiting = [];
  let idleTimer = null;
  let seq = 0;
  let startFailures = 0;
  let disabled = false;

  function clearIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = null;
  }

  function armIdleTimer() {
    clearIdleTimer();
    if (!current) return;
    idleTimer = setTimeout(dropWorker, idleMs);
    idleTimer.unref?.();
  }

  function dropWorker() {
    clearIdleTimer();
    const dropped = current;
    current = null;
    dropped?.thread.terminate().catch(() => {});
  }

  function finish(outcome) {
    const job = active;
    active = null;
    clearTimeout(job.timer);
    job.resolve(outcome);
    pump();
  }

  function countStartFailure(reason) {
    if (++startFailures < MAX_CONSECUTIVE_FAILURES || disabled) return;
    disabled = true;
    logger.warn(`[${label}] extraction worker disabled (${reason}) — indexing will extract on the main thread`);
  }

  function lose(worker, reason) {
    if (worker !== current) return;
    dropWorker();
    if (!worker.ready) countStartFailure(reason);
    if (!active) return;
    if (!worker.ready) return finish({ fallback: true, reason });
    logger.warn(`[${label}] skipped ${active.relPath}: the extraction worker stopped (${reason})`);
    finish(failed('EXTRACT_CRASHED', `the file could not be read: ${reason}`));
  }

  function receive(worker, message) {
    if (worker !== current) return;
    if (message?.ready) {
      worker.ready = true;
      startFailures = 0;
      return;
    }
    if (!active || message?.id !== active.id) return;
    finish(message.ok ? { ok: true, result: message.result } : { ok: false, error: message.error });
  }

  function startWorker() {
    try {
      const thread = new WorkerImpl(workerUrl, { resourceLimits: { maxOldGenerationSizeMb: memoryMb } });
      const worker = { thread, ready: false };
      thread.on('message', (message) => receive(worker, message));
      thread.on('error', (err) => {
        logError(`[${label}] extraction worker error`, err);
        lose(worker, err.message);
      });
      thread.on('exit', (code) => lose(worker, `worker exit ${code}`));
      current = worker;
      logger.info(`[${label}] extraction worker started`);
    } catch (err) {
      logError(`[${label}] extraction worker failed to start`, err);
      countStartFailure('worker threads unavailable');
    }
  }

  function pump() {
    if (active) return;
    active = waiting.shift() ?? null;
    if (!active) {
      current?.thread.unref?.();
      armIdleTimer();
      return;
    }
    clearIdleTimer();
    if (!current && !disabled) startWorker();
    if (!current) return finish({ fallback: true, reason: disabled ? 'disabled' : 'no worker' });
    send(current, active);
  }

  function send(worker, job) {
    worker.thread.ref?.();
    job.timer = setTimeout(() => lose(worker, `no answer after ${timeoutMs} ms`), timeoutMs);
    try {
      const { id, key, source, relPath } = job;
      worker.thread.postMessage({ id, key, source, relPath });
    } catch (err) {
      finish({ fallback: true, reason: `postMessage: ${err.message}` });
    }
  }

  return {
    run(key, source, relPath) {
      return new Promise((resolve) => {
        waiting.push({ id: ++seq, key, source, relPath, resolve });
        pump();
      });
    },

    shutdown() {
      const stopped = failed('EXTRACT_STOPPED', 'extraction stopped');
      for (const job of waiting) job.resolve(stopped);
      waiting = [];
      dropWorker();
      if (active) finish(stopped);
    },

    get started() { return current !== null; },
    get disabled() { return disabled; },
  };
}

export function viaWorker(pool, key, inProcess) {
  return async function extractViaWorker(source, relPath) {
    const outcome = await pool.run(key, source, relPath);
    if (outcome.ok) return outcome.result;
    if (outcome.fallback) return inProcess(source, relPath);
    const err = new Error(outcome.error?.message || 'extraction failed');
    if (outcome.error?.code) err.code = outcome.error.code;
    throw err;
  };
}
