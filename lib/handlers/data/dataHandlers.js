// lib/handlers/data/dataHandlers.js
// Handlers for data export/import MCP tools.
//
// export_data  — dumps all memories + wiki articles to a portable JSON file.
// import_data  — restores from that file, deduplicating by memory ID / wiki slug.
//
// Embeddings are NOT exported (they're large and backend-specific). The import
// handler should be followed by a backfill_embeddings call if semantic search
// is needed for the imported data.

import { writeFileSync } from 'node:fs';
import { mayEmbed } from "../../helpers/embeddings.js";
import { savedTier } from "../../privacy/tiers.js";
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gatedRead, gatedWrite } from '../../routes/paths.js';
import logger from '../../helpers/logger.js';

const EXPORT_VERSION = 1;
const REFUSED = new Set(['E_NOT_ALLOWED', 'E_SECRET', 'E_BAD_PATH', 'E_NO_ALLOWED_DIRS']);

function defaultExportPath() {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return join(homedir(), `aperio-export-${ts}.json`);
}

async function writeChosenPath(outPath, json) {
  const created = await gatedWrite(outPath, json, { mode: 'create' });
  return created.code === 'E_EXISTS' ? await gatedWrite(outPath, json, { mode: 'overwrite' }) : created;
}

export async function exportDataHandler(ctx, { output_path }) {
  const { store } = ctx;
  const outPath = output_path || defaultExportPath();

  const data = await store.exportAll();

  const payload = {
    aperio_export: EXPORT_VERSION,
    exported_at: new Date().toISOString(),
    counts: {
      memories: data.memories.length,
      wiki_articles: data.wiki_articles.length,
    },
    memories: data.memories,
    wiki_articles: data.wiki_articles,
  };

  const json = JSON.stringify(payload, null, 2);
  if (output_path) {
    const written = await writeChosenPath(outPath, json);
    if (!written.ok) {
      const why = REFUSED.has(written.code) ? `not allowed to write ${outPath}. ${written.message}` : written.message;
      return { content: [{ type: 'text', text: `❌ export_data: ${why}. Omit output_path to use the default backup location, or choose a path inside an allowed folder.` }] };
    }
  } else {
    writeFileSync(outPath, json, 'utf8');
  }

  const msg = [
    `✅ Exported ${payload.counts.memories} memories`,
    `and ${payload.counts.wiki_articles} wiki articles`,
    `to ${outPath}`,
    `(${(Buffer.byteLength(JSON.stringify(payload)) / 1024).toFixed(1)} KB)`,
  ].join(' ');

  logger.info(`[data] ${msg}`);
  return { content: [{ type: 'text', text: msg }] };
}

export async function importDataHandler(ctx, { input_path }) {
  const { store, embeddingQueue } = ctx;

  const source = await gatedRead(input_path);
  if (source.code === 'E_NOT_FOUND') {
    return { content: [{ type: 'text', text: `❌ File not found: ${input_path}` }] };
  }
  if (!source.ok) {
    const why = REFUSED.has(source.code) ? `not allowed to read ${input_path}. ${source.message}` : source.message;
    return { content: [{ type: 'text', text: `❌ import_data: ${why}` }] };
  }

  let payload;
  try {
    payload = JSON.parse(source.text);
  } catch (err) {
    return { content: [{ type: 'text', text: `❌ Could not parse ${input_path}: ${err.message}` }] };
  }

  if (!payload.aperio_export || !payload.memories || !payload.wiki_articles) {
    return { content: [{ type: 'text', text: `❌ ${input_path} is not a valid Aperio export file (missing aperio_export version or data arrays).` }] };
  }

  const result = await store.importAll({
    memories: payload.memories,
    wiki_articles: payload.wiki_articles,
  });

  let queued = 0;
  if (embeddingQueue) {
    const imported = new Set(result.importedIds);
    for (const m of payload.memories) {
      if (!imported.has(m.id)) continue;
      const tier = savedTier(m.tier, m.tags);
      if (!mayEmbed("memories", tier)) continue;
      embeddingQueue.enqueue(m.id, `${m.title}. ${m.content}`, tier);
      queued++;
    }
  }

  const msg = [
    `✅ Import complete:`,
    `${result.imported.memories} memories imported, ${result.skipped.memories} skipped`,
    `· ${result.imported.wiki} wiki articles imported, ${result.skipped.wiki} skipped`,
    result.rejected.length ? `· ${result.rejected.length} rejected: ${result.rejected.slice(0, 5).map((r) => `${r.id} ${r.field} ${r.why}`).join('; ')}` : '',
    queued > 0 ? `· ${queued} embeddings queued for backfill` : '',
  ].filter(Boolean).join('\n');

  logger.info(`[data] ${msg.replace(/\n/g, ' | ')}`);
  return { content: [{ type: 'text', text: msg }] };
}
