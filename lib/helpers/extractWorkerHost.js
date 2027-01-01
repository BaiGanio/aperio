import { parentPort } from 'node:worker_threads';

export function serveExtractors(extractors, prepareSource = (source) => source) {
  parentPort.on('message', async ({ id, key, source, relPath }) => {
    const fn = extractors[key];
    if (!fn) {
      parentPort.postMessage({ id, ok: false, error: { message: `unknown extractor key: ${key}`, code: 'EXTRACT_NO_KEY' } });
      return;
    }
    try {
      parentPort.postMessage({ id, ok: true, result: await fn(prepareSource(source), relPath) });
    } catch (err) {
      parentPort.postMessage({ id, ok: false, error: { message: err?.message ?? String(err), code: err?.code } });
    }
  });
  parentPort.postMessage({ ready: true });
}
