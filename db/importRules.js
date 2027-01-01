export const MEMORY_TYPES = new Set(["fact", "preference", "project", "decision", "solution", "source", "person", "inference", "workflow"]);
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isDate = (v) => v == null || !Number.isNaN(Date.parse(v));
const inRange = (v, lo, hi) => v == null || (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi);

export function memoryImportProblem(m) {
  if (typeof m?.id !== "string" || !UUID.test(m.id)) return { field: "id", why: "must be a UUID" };
  if (!MEMORY_TYPES.has(m.type)) return { field: "type", why: `unknown type ${JSON.stringify(m.type)}` };
  if (typeof m.title !== "string" || !m.title.trim()) return { field: "title", why: "must be a non-empty string" };
  if (typeof m.content !== "string" || !m.content.trim()) return { field: "content", why: "must be a non-empty string" };
  if (m.tags != null && (!Array.isArray(m.tags) || m.tags.some((t) => typeof t !== "string"))) return { field: "tags", why: "must be a list of strings" };
  if (!inRange(m.importance, 1, 5) || (m.importance != null && !Number.isInteger(Number(m.importance)))) return { field: "importance", why: "must be a whole number from 1 to 5" };
  if (m.tier != null && ![1, 2, 3].includes(Number(m.tier))) return { field: "tier", why: "must be 1, 2 or 3" };
  if (!inRange(m.confidence, 0, 1)) return { field: "confidence", why: "must be between 0 and 1" };
  for (const field of ["created_at", "updated_at", "expires_at"]) {
    if (!isDate(m[field])) return { field, why: "is not a date" };
  }
  return null;
}

const WIKI_STATUSES = new Set(["fresh", "stale", "draft", "archived"]);

export function wikiImportProblem(article) {
  if (article?.status != null && !WIKI_STATUSES.has(article.status)) return { field: "status", why: `unknown status ${JSON.stringify(article.status)}` };
  return null;
}

export function rejectRow(result, kind, id, problem) {
  if (problem) result.rejected.push({ kind, id: id ?? null, ...problem });
  return problem !== null;
}

export function importDates(m, now) {
  const iso = (v) => new Date(v).toISOString();
  const created = m.created_at ? iso(m.created_at) : now;
  return { created_at: created, updated_at: m.updated_at ? iso(m.updated_at) : created, valid_from: created };
}

export function assertImportCounts(kind, input, result) {
  const accounted = result.imported[kind] + result.skipped[kind] + result.rejected.filter((r) => r.kind === kind).length;
  if (accounted !== input.length) throw new Error(`import ${kind}: ${accounted} rows accounted for, ${input.length} given — rolled back`);
}
