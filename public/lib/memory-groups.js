// @ts-check
// public/lib/memory-groups.js - memories grouped by type for the sidebar (spec S3.4b,
// decision 2b). The v1 order (archive/v1-final public/scripts/chat.js TYPE_CONFIG),
// then the v2-only type. Pure: rows in, groups out.

/** @typedef {import('../state/memory-reducer.js').MemoryRow} MemoryRow */
/** @typedef {{ type: string, label: string, icon: string, count: number, rows: MemoryRow[], hidden: number }} Group */

export const GROUP_ORDER = Object.freeze(['fact', 'preference', 'project', 'decision', 'solution', 'source', 'person', 'inference', 'workflow']);
/** Rows shown per group before "Show N more" (v1 PREVIEW_COUNT). */
export const PREVIEW_COUNT = 3;

/** @type {Readonly<Record<string, [string, string]>>} type -> [label, icon] (v1 icons) */
export const GROUP_LOOK = Object.freeze({
  fact: ['Facts', '◈'], preference: ['Preferences', '◎'], project: ['Projects', '◱'], decision: ['Decisions', '◇'],
  solution: ['Solutions', '◈'], source: ['Sources', '◉'], person: ['People', '◯'], inference: ['Inferences', '◌'],
  workflow: ['Workflows', '⟳'],
});

/**
 * @param {MemoryRow[]} rows  newest first
 * @param {{ expanded: string[], filtering?: boolean }} opts
 * @returns {Group[]}
 */
export function groupRows(rows, { expanded, filtering = false }) {
  /** @type {Map<string, MemoryRow[]>} */
  const by = new Map();
  for (const r of rows) {
    const list = by.get(r.type);
    if (list) list.push(r);
    else by.set(r.type, [r]);
  }
  const types = [...GROUP_ORDER.filter((t) => by.has(t)), ...[...by.keys()].filter((t) => !GROUP_ORDER.includes(t))];
  return types.map((type) => {
    const all = /** @type {MemoryRow[]} */ (by.get(type));
    const showAll = filtering || expanded.includes(type);
    const shown = showAll ? all : all.slice(0, PREVIEW_COUNT);
    const [label, icon] = GROUP_LOOK[type] ?? [type, '·'];
    return { type, label, icon, count: all.length, rows: shown, hidden: all.length - shown.length };
  });
}
