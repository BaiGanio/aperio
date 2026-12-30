export function summarizeToolCalls(events) {
  const used = new Set();
  return events.flatMap((start, index) => {
    if (start.type !== "tool_start") return [];
    const at = events.findIndex((event, i) =>
      i > index && !used.has(i) && event.type === "tool_result" && event.seq === start.seq && event.name === start.name);
    if (at !== -1) used.add(at);
    const outcome = events[at];
    return [{
      seq: start.seq,
      name: start.name,
      arguments: start.arguments,
      ok: outcome?.ok,
      summary: outcome?.summary,
      detail: outcome?.detail,
      ms: outcome?.ms,
      pending: !outcome,
    }];
  });
}

export const confirmationTexts = (events) => events
  .map((event) => String(event.text ?? ""))
  .filter((text) => /^✅\s*Executed on/.test(text));

export function turnSettled(events, { turnId, approvals }) {
  const completed = events.filter((event) => event.type === "turn_complete");
  return completed.some((event) => event.turnId === turnId)
    && completed.filter((event) => event.turnId == null).length >= approvals;
}
