export function makeSinkEmitter({ approvals = [] } = {}) {
  const events = [];
  const toolsUsed = [];
  const offloadStats = { count: 0, bytes: 0 };
  let failure = null;
  return {
    events,
    toolsUsed,
    offloadStats,
    get failure() { return failure; },
    emitter: {
      send(obj) {
        events.push(obj);
        if (obj?.type === "stream_end") failure = obj.failed ? obj.text || "the model gave no answer" : null;
        if (obj?.type === "error") failure = obj.text || "the model call failed";
        if (obj?.type === "tool" && obj.name) toolsUsed.push(obj.name);
        if (obj?.type === "action_confirm_pending" && obj.token) approvals.push(obj.token);
        if (obj?.type === "tool_result_offloaded") {
          offloadStats.count++;
          offloadStats.bytes += Number(obj.byteCount) || 0;
        }
      },
    },
  };
}
