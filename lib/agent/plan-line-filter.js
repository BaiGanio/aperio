import { PLAN_MARKER, stripPlanLines } from "./planning-middleware.js";

export function installPlanLineFilter(emitter) {
  const originalSend = emitter.send;
  let mode = "probe";
  let held = "";

  const forward = text => { if (text) originalSend.call(emitter, { type: "token", text }); };

  function feed(text) {
    if (mode === "pass") return forward(text);
    held += text;
    if (mode === "probe") {
      const head = held.trimStart();
      if (head.length < PLAN_MARKER.length && PLAN_MARKER.startsWith(head)) return;
      if (!head.startsWith(PLAN_MARKER)) {
        mode = "pass";
        const out = held;
        held = "";
        return forward(out);
      }
      mode = "drop";
    }
    const lineEnd = held.indexOf("\n", held.indexOf(PLAN_MARKER));
    if (lineEnd < 0) return;
    const rest = held.slice(lineEnd + 1).replace(/^\n+/, "");
    held = "";
    mode = "probe";
    if (rest) feed(rest);
  }

  function settle() {
    if (mode === "probe") forward(held);
    held = "";
    mode = "probe";
  }

  emitter.send = (msg) => {
    if (msg?.type === "token" && typeof msg.text === "string") return feed(msg.text);
    settle();
    if (msg?.type === "stream_end" && typeof msg.text === "string") {
      return originalSend.call(emitter, { ...msg, text: stripPlanLines(msg.text) });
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
