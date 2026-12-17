import { PLAN_MARKER, findPlanBlock, stripPlanBlocks } from "./plan-block.js";

const STREAM_BOUNDARIES = new Set(["stream_start", "stream_end", "retract"]);

export function installPlanLineFilter(emitter) {
  const originalSend = emitter.send;
  let mode = "probe";
  let held = "";

  const forward = text => { if (text) originalSend.call(emitter, { type: "token", text }); };

  function feed(text) {
    held += text;
    while (held) {
      if (mode === "pass") {
        const lineEnd = held.indexOf("\n");
        if (lineEnd < 0) { forward(held); held = ""; return; }
        forward(held.slice(0, lineEnd + 1));
        held = held.slice(lineEnd + 1);
        mode = "probe";
        continue;
      }
      if (mode === "eat") {
        held = held.replace(/^[ \t]*\n*/, "");
        if (!held) return;
        mode = "probe";
        continue;
      }
      if (mode === "probe") {
        const head = held.replace(/^[ \t]+/, "");
        if (head.startsWith(PLAN_MARKER)) { mode = "drop"; continue; }
        if (head.length < PLAN_MARKER.length && PLAN_MARKER.startsWith(head)) return;
        mode = "pass";
        continue;
      }
      const block = findPlanBlock(held);
      if (!block || block.end === null) return;
      held = held.slice(block.end);
      mode = "eat";
    }
  }

  function settle() {
    if (mode === "probe" || mode === "pass") forward(held);
    held = "";
    mode = "probe";
  }

  emitter.send = (msg) => {
    if (msg?.type === "token" && typeof msg.text === "string") return feed(msg.text);
    if (msg?.type === "retract") { held = ""; mode = "probe"; }
    else if (STREAM_BOUNDARIES.has(msg?.type)) settle();
    if (msg?.type === "stream_end" && typeof msg.text === "string") {
      return originalSend.call(emitter, { ...msg, text: stripPlanBlocks(msg.text) });
    }
    return originalSend.call(emitter, msg);
  };

  return {
    restore() {
      settle();
      emitter.send = originalSend;
    },
  };
}
