export function formatRecallRow(m) {
  const simNote  = m.similarity  !== undefined ? ` [similarity: ${(m.similarity * 100).toFixed(1)}%]` : "";
  const confNote = m.confidence  !== undefined && m.confidence < 1.0 ? ` [confidence: ${(m.confidence * 100).toFixed(0)}%]` : "";
  return `[${m.type.toUpperCase()}] ${m.title}${simNote}${confNote} (importance: ${m.importance})\n${m.content}\nTags: ${(m.tags || []).join(", ") || "none"}\nID: ${m.id}`;
}
