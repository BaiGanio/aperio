export const TOOL_SEARCH_NAME = "tool_search";

const MAX_KEYWORD_MATCHES = 5;
const MIN_TERM_LENGTH = 3;

export const TOOL_GROUP_SUMMARIES = Object.freeze({
  wiki: "wiki articles",
  "file-read": "read .docx files",
  "file-edit": "append to files, syntax check",
  "file-generate": "make xlsx/docx, run node or python scripts",
  "file-project": "scan a project tree",
  "file-delete": "delete files, asks the user first",
  codegraph: "code symbols, callers, outlines",
  docgraph: "search indexed documents",
  web: "fetch pages, web search",
  vision: "read and describe images",
  github: "GitHub issues and repos",
  database: "SQL over saved connections",
  extraction: "learned document templates",
  settings: "where a setting or an API key of this app goes, and if it is set; propose a change",
  indexing: "index a folder",
  other: "other tools",
});

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Tool names, group names, or keywords, separated by spaces or commas. Example: \"github\" or \"db_query db_schema\" or \"fetch web page\".",
    },
  },
  required: ["query"],
};

export function groupDeferredTools(names, groups, alwaysOffered) {
  const grouped = new Map();
  const placed = new Set(alwaysOffered);
  for (const [group, members] of Object.entries(groups)) {
    for (const name of members) {
      if (!names.includes(name) || placed.has(name)) continue;
      placed.add(name);
      if (!grouped.has(group)) grouped.set(group, []);
      grouped.get(group).push(name);
    }
  }
  const other = names.filter(name => !placed.has(name));
  if (other.length) grouped.set("other", other);
  return grouped;
}

export function formatDeferredToolList(grouped) {
  if (!grouped.size) return "";
  const lines = [...grouped].map(([group, members]) =>
    `- ${group}${TOOL_GROUP_SUMMARIES[group] ? ` (${TOOL_GROUP_SUMMARIES[group]})` : ""}: ${members.join(", ")}`);
  return [
    "MORE TOOLS: the tools below exist but are not loaded yet. Call tool_search with a tool name, a group name, or keywords to load them. A loaded tool stays loaded for the rest of the conversation. Do not tell the user you cannot do something before you check this list.",
    ...lines,
  ].join("\n");
}

export function matchTools(query, { names, groups, describe }) {
  const terms = String(query ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  const known = new Set(names);
  const picked = new Set();
  for (const term of terms) {
    if (known.has(term)) picked.add(term);
    else if (groups[term]) for (const name of groups[term]) if (known.has(name)) picked.add(name);
  }
  if (picked.size) return [...picked];
  const words = terms.filter(term => term.length >= MIN_TERM_LENGTH);
  return names
    .map(name => {
      const text = `${name} ${describe(name)}`.toLowerCase();
      return { name, score: words.filter(word => text.includes(word)).length };
    })
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, MAX_KEYWORD_MATCHES)
    .map(entry => entry.name);
}

function firstSentence(text = "") {
  const line = String(text).split("\n")[0].trim();
  const end = line.search(/[.!?](\s|$)/);
  return end >= 0 ? line.slice(0, end + 1) : line;
}

export function formatToolSearchResult({ query, matched, offered, describe, groupNames, schemaOf = null }) {
  if (!matched.length) {
    return `No tool matches "${query}". Try a group name: ${groupNames.join(", ")}.`;
  }
  const ready = matched.filter(name => offered.has(name));
  const blocked = matched.filter(name => !offered.has(name));
  const lines = [];
  if (ready.length) {
    lines.push(`Loaded ${ready.length} tool(s). You can call them now:`);
    for (const name of ready) lines.push(schemaOf
      ? `- ${name}: ${describe(name)}\n  parameters: ${JSON.stringify(schemaOf(name) ?? {})}`
      : `- ${name}: ${firstSentence(describe(name))}`);
  }
  if (blocked.length) {
    lines.push(`Not available in this turn (the tool budget is full, or this turn's rules hide them): ${blocked.join(", ")}.`);
  }
  return lines.join("\n");
}

export function createToolSearchTool(run) {
  return {
    name: TOOL_SEARCH_NAME,
    description: "Load more tools. Give a tool name, a group name, or keywords. The tools you load can be called right after this, and they stay loaded for the rest of the conversation.",
    inputSchema: INPUT_SCHEMA,
    handler: (args, context) => run(args ?? {}, context ?? {}),
  };
}
