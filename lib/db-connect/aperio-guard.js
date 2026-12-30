import { classify } from "./classify.js";

export const READABLE_TABLES = new Set([
  "memories",
  "wiki_articles", "wiki_article_sources", "wiki_article_revisions",
  "cg_repos", "cg_files", "cg_symbols", "cg_edges", "cg_communities", "cg_symbol_metrics",
  "docgraph_repos", "docgraph_documents", "docgraph_sections", "docgraph_chunks", "docgraph_refs",
  "issue_triage", "model_facts", "extraction_templates", "extraction_log",
]);

const LOCAL_ONLY_TABLES = new Set(["memories", "wiki_articles", "wiki_article_sources", "wiki_article_revisions"]);

const STATEMENTS = new Set(["SELECT", "WITH", "EXPLAIN", "VALUES", "TABLE"]);
const SCHEMA_TABLES = new Set(["sqlite_master", "sqlite_schema"]);
const CALLABLE = new Set([
  "all", "and", "any", "as", "by", "case", "distinct", "else", "except", "exists", "explain", "filter", "from",
  "group", "having", "in", "intersect", "join", "lateral", "like", "limit", "materialized", "not", "offset", "on",
  "or", "order", "over", "partition", "select", "some", "then", "union", "using", "values", "when", "where",
  "char", "character", "decimal", "numeric", "timestamp", "varchar", "varying",
  "abs", "avg", "cast", "ceil", "ceiling", "coalesce", "concat", "concat_ws", "count", "cume_dist", "date",
  "date_part", "date_trunc", "datetime", "dense_rank", "extract", "first_value", "floor", "greatest",
  "group_concat", "ifnull", "iif", "instr", "julianday", "lag", "last_value", "lead", "least", "left", "length",
  "lower", "ltrim", "max", "min", "now", "ntile", "nullif", "percent_rank", "position", "rank", "replace", "right",
  "round", "row_number", "rtrim", "sign", "split_part", "strftime", "string_agg", "substr", "substring", "sum",
  "time", "to_char", "to_date", "total", "trim", "unixepoch", "unnest", "upper",
  "array_agg", "array_length", "json_agg", "json_array_length", "json_each", "json_extract", "json_group_array",
  "json_type", "jsonb_array_elements", "jsonb_array_elements_text", "jsonb_array_length",
]);

const AMBIGUOUS_TEXT = /\\|\/\*|--|u&|\buescape\b/i;
const WORD = /[\p{L}_][\p{L}\p{N}_$]*/gu;
const CALL = /([\p{L}_][\p{L}\p{N}_$]*)["`\]]?\s*\(/gu;
const TEXT_HINT = "Put search text in `params`, not in the SQL.";

export function aperioReadProblem(sql, tableNames, { providerIsLocal = false } = {}) {
  const { keyword } = classify(sql);
  if (!STATEMENTS.has(keyword)) return `${keyword} is not available on the \`aperio\` connection. Use SELECT, or db_schema for the structure.`;
  if (AMBIGUOUS_TEXT.test(sql)) return `Comments, backslashes and Unicode escapes are not allowed on the \`aperio\` connection. ${TEXT_HINT}`;

  const readable = [...READABLE_TABLES].filter((name) => providerIsLocal || !LOCAL_ONLY_TABLES.has(name));
  const blocked = new Set(tableNames.map((name) => name.toLowerCase()).filter((name) => !readable.includes(name)));
  const isBlocked = (word) => blocked.has(word)
    || (/^(sqlite|pg)_/.test(word) && !SCHEMA_TABLES.has(word));
  const words = [...sql.matchAll(WORD)].map(([word]) => word.toLowerCase());
  const table = words.find(isBlocked);
  if (LOCAL_ONLY_TABLES.has(table)) return `"${table}" is not available through SQL to a cloud model, because it can hold private memories. Use the recall or wiki tools.`;
  if (table) return `"${table}" is private on the \`aperio\` connection. Readable tables: ${readable.join(", ")}. ${TEXT_HINT}`;

  const call = [...sql.matchAll(CALL)].map(([, name]) => name.toLowerCase()).find((name) => !CALLABLE.has(name));
  if (call) return `"${call}(" is not an allowed function on the \`aperio\` connection. ${TEXT_HINT}`;
  return null;
}
