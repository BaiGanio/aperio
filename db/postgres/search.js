import { rowToMemory, rowToSelf, toVec } from './mappers.js';

const anyWordQuery = (lang, param) => `replace(plainto_tsquery('${lang}', ${param})::text, ' & ', ' | ')::tsquery`;
const TITLE_WEIGHTED = `setweight(to_tsvector(COALESCE(lang, 'simple')::regconfig, title), 'A') || to_tsvector(COALESCE(lang, 'simple')::regconfig, content)`;
const relevance = (lang, param) => `ts_rank('{0.25, 0.25, 0.25, 1.0}', ${TITLE_WEIGHTED}, ${anyWordQuery(lang, param)}, 1)`;

function sqlParams(...values) {
  return { values, add(value) { values.push(value); return `$${values.length}`; } };
}

const tagsOverlap = (p, tags) => (tags?.length ? [`tags && ${p.add(tags)}`] : []);

function memoryFilters(p, { asOf, maxTier, type, tags }) {
  const at = asOf ? p.add(asOf) : null;
  return [
    `(expires_at IS NULL OR expires_at > now())`,
    at
      ? `(valid_from <= ${at}::timestamptz AND (valid_until IS NULL OR valid_until > ${at}::timestamptz))`
      : `valid_until IS NULL`,
    `tier <= ${p.add(maxTier)}`,
    ...(type ? [`type = ${p.add(type)}`] : []),
    ...tagsOverlap(p, tags),
  ];
}

async function recallRows(pool, { table, mapRow, filters, query, queryEmbedding, limit = 10, mode = 'auto', lang = 'english', order = 'importance' }) {
  const useVector = !!queryEmbedding && mode !== 'fulltext';
  const useText   = !!query          && mode !== 'semantic';

  if (useVector && useText) {
    const p = sqlParams(toVec(queryEmbedding), query);
    const conds = filters(p);
    const limitParam = p.add(limit);
    const { rows } = await pool.query(`
      WITH vector_ranked AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY embedding <=> $1::vector) AS rank
        FROM ${table}
        WHERE ${[...conds, 'embedding IS NOT NULL'].join(' AND ')}
        LIMIT 60
      ),
      fts_ranked AS (
        SELECT id, ROW_NUMBER() OVER (
          ORDER BY ${relevance(lang, '$2')} DESC
        ) AS rank
        FROM ${table}
        WHERE ${[...conds, `search_vector @@ ${anyWordQuery(lang, '$2')}`].join(' AND ')}
        LIMIT 60
      ),
      fused AS (
        SELECT
          COALESCE(v.id, f.id) AS id,
          COALESCE(1.0 / (60 + v.rank), 0.0)
            + COALESCE(1.0 / (60 + f.rank), 0.0) AS rrf_score
        FROM vector_ranked v
        FULL OUTER JOIN fts_ranked f ON v.id = f.id
      )
      SELECT m.*, fu.rrf_score
      FROM fused fu
      JOIN ${table} m ON m.id = fu.id
      ORDER BY fu.rrf_score DESC
      LIMIT ${limitParam}
    `, p.values);

    const maxRrf = Number.parseFloat(rows[0]?.rrf_score) || 1;
    return rows.map(r => ({ ...mapRow(r), similarity: Number.parseFloat(r.rrf_score) / maxRrf }));
  }

  if (useVector) {
    const p = sqlParams(toVec(queryEmbedding));
    const conds = [...filters(p), 'embedding IS NOT NULL'];
    const limitParam = p.add(limit);
    const { rows } = await pool.query(
      `SELECT *, 1 - (embedding <=> $1::vector) AS similarity
       FROM ${table}
       WHERE ${conds.join(' AND ')}
       ORDER BY embedding <=> $1::vector
       LIMIT ${limitParam}`,
      p.values
    );
    if (rows.length || !useText) {
      return rows.map(r => ({ ...mapRow(r), similarity: Number.parseFloat(r.similarity) }));
    }
  }

  const p = sqlParams();
  const conds = filters(p);
  const queryParam = query ? p.add(query) : null;
  if (queryParam) conds.push(`search_vector @@ ${anyWordQuery(lang, queryParam)}`);
  const limitParam = p.add(limit);

  const selectScore = queryParam ? `, ${relevance(lang, queryParam)} AS ts_score` : '';
  const orderBy = queryParam
    ? 'ts_score DESC, importance DESC, created_at DESC'
    : order === 'recent' ? 'created_at DESC' : 'importance DESC, created_at DESC';
  const { rows } = await pool.query(
    `SELECT *${selectScore} FROM ${table}
     ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}
     ORDER BY ${orderBy}
     LIMIT ${limitParam}`,
    p.values
  );

  if (queryParam) {
    const maxScore = Math.max(...rows.map(r => parseFloat(r.ts_score) || 0), 0.001);
    return rows.map(r => ({ ...mapRow(r), similarity: parseFloat(r.ts_score) / maxScore }));
  }
  return rows.map(r => ({ ...mapRow(r), similarity: r.confidence ?? 1.0 }));
}

export async function recallMemories(pool, { query, queryEmbedding, type, tags, limit, mode, lang, asOf = null, order, maxTier = 3 }) {
  return recallRows(pool, {
    table: 'memories',
    mapRow: rowToMemory,
    filters: p => memoryFilters(p, { asOf, maxTier, type, tags }),
    query, queryEmbedding, limit, mode, lang, order,
  });
}

export async function recallSelfMemories(pool, { query, queryEmbedding, tags, limit, mode, lang }) {
  return recallRows(pool, {
    table: 'self_memories',
    mapRow: rowToSelf,
    filters: p => tagsOverlap(p, tags),
    query, queryEmbedding, limit, mode, lang,
  });
}
