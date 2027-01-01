import { ftsMatchQuery, nowIso, rowToMemory, rowToSelf, vecBuf } from './mappers.js';

export function tagsMatch(tags, params, alias = 'm') {
  if (!tags?.length) return [];
  tags.forEach((t, i) => { params[`t${i}`] = t; });
  return [`EXISTS (
      SELECT 1 FROM json_each(${alias}.tags) je
       WHERE je.value IN (${tags.map((_, i) => `@t${i}`).join(', ')})
    )`];
}

function memoryFilters({ asOf, maxTier, type, tags }) {
  const params = { now: nowIso(), maxTier };
  const conds = [`(m.expires_at IS NULL OR m.expires_at > @now)`, `m.tier <= @maxTier`];
  if (asOf) {
    conds.push(`(m.valid_from <= @asof AND (m.valid_until IS NULL OR m.valid_until > @asof))`);
    params.asof = asOf;
  } else {
    conds.push(`m.valid_until IS NULL`);
  }
  if (type) { conds.push(`m.type = @type`); params.type = type; }
  conds.push(...tagsMatch(tags, params));
  return { where: conds.join(' AND '), params };
}

function selfFilters({ tags }) {
  const params = {};
  const conds = tagsMatch(tags, params);
  return { where: conds.length ? conds.join(' AND ') : '1=1', params };
}

async function recallRows(db, { table, mapRow, filters, query, queryEmbedding, limit = 10, mode = 'auto', order = 'importance' }) {
  const ftsQuery  = ftsMatchQuery(query);
  const useVector = !!queryEmbedding && mode !== 'fulltext';
  const useText   = !!ftsQuery       && mode !== 'semantic';
  const cap       = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 50);
  const fts = `${table}_fts`;
  const vec = `vec_${table}`;
  const { where, params: baseParams } = filters;
  const matching = `v.rowid IN (SELECT m.rowid FROM ${table} m WHERE ${where})`;

  if (useVector && useText) {
    const rows = db.prepare(`
      WITH vector_ranked AS (
        SELECT v.rowid AS rid, ROW_NUMBER() OVER (ORDER BY v.distance) AS rank
          FROM ${vec} v
         WHERE v.embedding MATCH @vec AND k = 60 AND ${matching}
      ),
      fts_ranked AS (
        SELECT f.rowid AS rid, ROW_NUMBER() OVER (ORDER BY bm25(${fts}, 4.0, 1.0)) AS rank
          FROM ${fts} f
          JOIN ${table} m ON m.rowid = f.rowid
         WHERE ${fts} MATCH @q AND ${where}
         LIMIT 60
      ),
      fused AS (
        SELECT COALESCE(v.rid, f.rid) AS rid,
               COALESCE(1.0/(60+v.rank), 0.0) + COALESCE(1.0/(60+f.rank), 0.0) AS rrf
          FROM vector_ranked v
          LEFT JOIN fts_ranked f ON v.rid = f.rid
        UNION
        SELECT COALESCE(v.rid, f.rid) AS rid,
               COALESCE(1.0/(60+v.rank), 0.0) + COALESCE(1.0/(60+f.rank), 0.0) AS rrf
          FROM fts_ranked f
          LEFT JOIN vector_ranked v ON v.rid = f.rid
      )
      SELECT m.*, MAX(fu.rrf) AS rrf_score
        FROM fused fu
        JOIN ${table} m ON m.rowid = fu.rid
       GROUP BY m.id
       ORDER BY rrf_score DESC
       LIMIT @cap
    `).all({ ...baseParams, vec: vecBuf(queryEmbedding), q: ftsQuery, cap });
    const maxRrf = Number(rows[0]?.rrf_score) || 1;
    return rows.map(r => ({ ...mapRow(r), similarity: Number(r.rrf_score) / maxRrf }));
  }

  if (useVector) {
    const rows = db.prepare(`
      SELECT m.*, (1.0 - vec_distance_cosine(v.embedding, @vec)) AS similarity
        FROM ${vec} v
        JOIN ${table} m ON m.rowid = v.rowid
       WHERE v.embedding MATCH @vec AND k = @cap AND ${matching}
       ORDER BY similarity DESC
    `).all({ ...baseParams, vec: vecBuf(queryEmbedding), cap });
    if (rows.length || !useText) return rows.map(r => ({ ...mapRow(r), similarity: Number(r.similarity) }));
  }

  if (useText) {
    const rows = db.prepare(`
      SELECT m.*, (-bm25(${fts}, 4.0, 1.0)) AS ts_score
        FROM ${fts} f
        JOIN ${table} m ON m.rowid = f.rowid
       WHERE ${fts} MATCH @q AND ${where}
       ORDER BY ts_score DESC
       LIMIT @cap
    `).all({ ...baseParams, q: ftsQuery, cap });
    const maxScore = Math.max(...rows.map(r => Number(r.ts_score) || 0), 0.001);
    return rows.map(r => ({ ...mapRow(r), similarity: Number(r.ts_score) / maxScore }));
  }

  const orderBy = order === 'recent'
    ? 'm.created_at DESC'
    : 'm.importance DESC, m.created_at DESC';
  const rows = db.prepare(`
    SELECT m.* FROM ${table} m
     WHERE ${where}
     ORDER BY ${orderBy}
     LIMIT @cap
  `).all({ ...baseParams, cap });
  return rows.map(r => ({ ...mapRow(r), similarity: r.confidence ?? 1.0 }));
}

export async function recallMemories(db, { query, queryEmbedding, type, tags, limit, mode, asOf = null, order, maxTier = 3 }) {
  return recallRows(db, {
    table: 'memories',
    mapRow: rowToMemory,
    filters: memoryFilters({ asOf, maxTier, type, tags }),
    query, queryEmbedding, limit, mode, order,
  });
}

export async function recallSelfMemories(db, { query, queryEmbedding, tags, limit, mode }) {
  return recallRows(db, {
    table: 'self_memories',
    mapRow: rowToSelf,
    filters: selfFilters({ tags }),
    query, queryEmbedding, limit, mode,
  });
}
