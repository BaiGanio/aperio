import { withRepo } from '../helpers/graphBackend.js';

export const symbolEmbedText = (s) => [s.name, s.signature, s.doc].filter(Boolean).join('. ');
export const callDepth = (depth) => Math.min(Math.max(depth, 1), 5);

export async function walkCallEdges(startId, depth, fetchHop) {
  const seen = new Set([startId]);
  let frontier = [startId];
  const out = [];
  for (let hop = 1; hop <= depth && frontier.length; hop++) {
    const rows = await fetchHop(frontier);
    const next = [];
    for (const r of rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      next.push(r.id);
      out.push(withRepo({ hop, qualified: r.qualified, kind: r.kind, name: r.name, path: r.path, root_path: r.root_path, line: r.src_line }));
    }
    frontier = next;
  }
  return out;
}
