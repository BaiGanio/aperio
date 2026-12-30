import { mock } from "node:test";
import assert from "node:assert/strict";
import { createTurnLock } from "../../lib/emitters/handlers/ws/turnLock.js";

const frame = (delta, finish = null) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

const toolCall = (index, name) =>
  frame({ tool_calls: [{ index, id: `call-${index}`, type: "function", function: { name, arguments: "{}" } }] });

function sse(chunks, signal, open = false) {
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    text: async () => "",
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        if (!open) return controller.close();
        signal.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
    }),
  };
}

function startTurn(runLoop, makeCtx, { reply, callTool = async () => "ok" }) {
  const lock = createTurnLock();
  const chatRequests = [];
  mock.method(globalThis, "fetch", async (url, init) => {
    if (!String(url).endsWith("/chat/completions")) return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    chatRequests.push(url);
    return reply(chatRequests.length, init.signal);
  });
  const messages = [{ role: "user", content: "Do it" }];
  const sent = [];
  const tools = mock.fn((name) => callTool(name, lock));
  const emitter = { send: (event) => { sent.push(event); if (event.type === "token") lock.onToken?.(); } };
  const result = (onToken) => {
    lock.onToken = onToken && (() => onToken(lock));
    return runLoop(messages, emitter, {}, lock.getAbort, lock.setAbort, makeCtx({
      callTool: tools,
      getOpenAiTools: () => ["first", "second"].map(name => ({ type: "function", function: { name, parameters: {} } })),
    }));
  };
  return { result, chatRequests, messages, sent, tools };
}

export async function assertStopDuringToolEndsTurn(runLoop, makeCtx) {
  const turn = startTurn(runLoop, makeCtx, {
    callTool: async (_name, lock) => { lock.stop(); return "ok"; },
    reply: (count) => sse(count === 1
      ? [toolCall(0, "first"), toolCall(1, "second"), frame({}, "tool_calls"), "data: [DONE]\n\n"]
      : [frame({ content: "ANSWER AFTER STOP" }), frame({}, "stop"), "data: [DONE]\n\n"]),
  });
  assert.equal(await turn.result(), "");
  assert.equal(turn.chatRequests.length, 1, "no request after Stop");
  assert.deepEqual(turn.tools.mock.calls.map(call => call.arguments[0]), ["first"], "no tool starts after Stop");
  assert.deepEqual(turn.messages.at(-1).content.map(result => result.tool_use_id), ["call-0", "call-1"]);
  assert.match(turn.messages.at(-1).content[1].content, /not run/i);
  assert.equal(turn.sent.at(-1).type, "stream_end");
}

export async function assertStopDuringAnswerEndsTurn(runLoop, makeCtx) {
  const turn = startTurn(runLoop, makeCtx, {
    reply: (_count, signal) => sse([frame({ content: "Half an answer" })], signal, true),
  });
  assert.equal(await turn.result(lock => lock.stop()), "");
  assert.equal(turn.chatRequests.length, 1);
  assert.equal(turn.sent.at(-1).type, "stream_end");
  assert.equal(turn.sent.some(event => event.failed), false);
}
