import { watchFailure } from "./watchFailure.js";

export function makeSinkEmitter({ approvals = [] } = {}) {
  const events = [];
  const toolsUsed = [];
  const offloadStats = { count: 0, bytes: 0 };
  const watched = watchFailure({
    send(obj) {
      events.push(obj);
      if (obj?.type === "tool" && obj.name) toolsUsed.push(obj.name);
      if (obj?.type === "action_confirm_pending" && obj.token) approvals.push(obj.token);
      if (obj?.type === "tool_result_offloaded") {
        offloadStats.count++;
        offloadStats.bytes += Number(obj.byteCount) || 0;
      }
    },
  });
  return {
    events,
    toolsUsed,
    offloadStats,
    get failure() { return watched.failure; },
    emitter: watched.emitter,
  };
}
