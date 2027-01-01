import logger from './logger.js';
import { embedForStore } from './vecMeta.js';
import { mayEmbed } from './embeddings.js';

const ROW_READERS = { memories: 'getById', self_memories: 'getSelfById' };
const GONE = Symbol('gone');

export function createEmbeddingQueue({ store, generateEmbedding, storeName = 'memories', setEmbedding }) {
  const queue = new Map();
  const applyEmbedding = setEmbedding ?? ((id, embedding) => store.setEmbedding(id, embedding));

  const reader = ROW_READERS[storeName];

  function enqueue(id, text, tier) {
    if (!mayEmbed(storeName, tier)) return;
    queue.set(id, { text, attempts: 0, nextRetryAt: 0 });
  }

  async function currentText(id) {
    if (!store[reader]) return queue.get(id)?.text ?? GONE;
    const row = await store[reader](id);
    return !row || row.valid_until ? GONE : `${row.title}. ${row.content}`;
  }

  async function flush() {
    if (queue.size === 0) return;
    const now = Date.now();
    for (const [id, entry] of queue) {
      if (entry.nextRetryAt > now) continue;
      entry.attempts++;
      try {
        const text = await currentText(id);
        if (text === GONE) { queue.delete(id); continue; }
        const { embedding, deferred } = await embedForStore(store, storeName,
          () => generateEmbedding(text));
        if (deferred) {
          logger.info(`[embedding-queue] id=${id} handed to the ${storeName} reindex driver — dropped from the retry queue`);
          queue.delete(id);
          continue;
        }
        if (!embedding) throw new Error('null result');
        if (await currentText(id) !== text) {
          entry.attempts--;
          continue;
        }
        await applyEmbedding(id, embedding);
        queue.delete(id);
        logger.info(`[embedding-queue] id=${id} embedded on attempt ${entry.attempts}`);
      } catch (err) {
        if (entry.attempts >= 3) {
          logger.warn(`[embedding-queue] id=${id} dropped after 3 failed attempts: ${err.message}`);
          queue.delete(id);
        } else {
          const backoffMs = (2 ** entry.attempts) * 15_000;
          entry.nextRetryAt = now + backoffMs;
          logger.debug(`[embedding-queue] id=${id} attempt ${entry.attempts} failed, retry in ${backoffMs / 1000}s`);
        }
      }
    }
  }

  const timer = setInterval(flush, 60_000);
  timer.unref?.();

  return {
    enqueue,
    size: () => queue.size,
    shutdown() { clearInterval(timer); },
  };
}
