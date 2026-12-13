import logger from "./logger.js";
import { embedForStore } from "./vecMeta.js";

export async function backfillMemoryEmbeddings(store, { tag, doneLabel = "embeddings", skipWhenEmpty = false }) {
  try {
    const pending = await store.listWithoutEmbeddings();
    if (skipWhenEmpty && pending.length === 0) return;
    const { generateEmbedding } = await import("./embeddings.js");
    let embedded = 0;
    for (const row of pending) {
      const { embedding, deferred } = await embedForStore(store, "memories",
        () => generateEmbedding(`${row.title}. ${row.content}`));
      if (deferred) {
        logger.info(`[${tag}] backfill deferred to the reindex driver after ${embedded}/${pending.length}`);
        break;
      }
      if (embedding) { await store.setEmbedding(row.id, embedding); embedded++; }
    }
    logger.info(`[${tag}] backfill complete: ${embedded} ${doneLabel}`);
  } catch (err) {
    logger.error(`[${tag}] backfill error:`, err.message);
  }
}
