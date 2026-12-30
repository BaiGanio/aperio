import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useEmbedder } from "../../../helpers/useEmbedder.js";
import { makeWsHandler } from "../../../../lib/emitters/handlers/wsHandler.js";
import { getSession } from "../../../../lib/helpers/sessions.js";

process.env.APERIO_NO_LLAMA_LOG = "1";

const FACT = "My database port is 5433.";

function connect(handler) {
  const sent = [];
  const listeners = {};
  handler({ send: (raw) => sent.push(JSON.parse(raw)), on: (event, fn) => { listeners[event] = fn; } });
  return {
    sent,
    ids: () => sent.filter((m) => m.type === "session_created").map((m) => m.id),
    emit: (data) => listeners.message(Buffer.from(JSON.stringify(data))),
    close: () => listeners.close(),
  };
}

function setup(t, { provider = { name: "anthropic", model: "claude-haiku-4-5", contextWindow: 200_000 } } = {}) {
  useEmbedder(t, "voyage");
  const varRoot = mkdtempSync(join(tmpdir(), "aperio-lookup-"));
  t.after(() => rmSync(varRoot, { recursive: true, force: true }));
  const calls = [];
  const state = { trim: null };
  const agent = {
    provider, NO_TOOLS: false, THINKS: false, mcpTools: [],
    callTool: async () => "OK",
    clearDocSessionCache: async () => {},
    handleRememberIntent: async () => {},
    buildGreeting: async () => ({ staticGreeting: "Hi" }),
    warmCache: async () => false,
    runAgentLoop: async (messages, _emitter, opts) => {
      calls.push({ context: (opts.turnContext ?? []).join("\n"), messages: [...messages] });
      if (state.trim) {
        opts.onHistoryTrimmed(messages.splice(0, messages.length - 1), state.trim);
        state.trim = null;
      }
      const text = /port/.test(String(messages.at(-1)?.content)) ? "Got it." : "Fine, done.";
      if (!opts.noTools) messages.push({ role: "assistant", content: text });
      return "- summary";
    },
  };
  const handler = makeWsHandler({ agent, store: { listAll: async () => [] }, varRoot });
  const chat = async (ws, text) => {
    await ws.emit({ type: "chat", text });
    return calls.at(-1).context;
  };
  return { handler, chat, state, agent };
}

async function longChat({ handler, chat, state }) {
  const ws = connect(handler);
  await chat(ws, FACT);
  state.trim = "- goal: set up the database";
  await chat(ws, "Next topic, please continue.");
  return ws;
}

describe("old messages can be found after they leave the context window", () => {
  test("after a compact, and the summary is saved with the session but not to memory", async (t) => {
    const env = setup(t);
    const saved = [];
    env.agent.callTool = async (name) => { saved.push(name); return "OK"; };
    const ws = await longChat(env);
    assert.match(await env.chat(ws, "What was my database port?"), /5433/);
    assert.equal(getSession(ws.ids()[0]).summaries.at(-1).content, "- goal: set up the database");
    assert.ok(!saved.includes("remember"));
  });

  test("a cut whose summary cannot be saved still saves the old messages (F-R4-A07-5)", async (t) => {
    const env = setup(t);
    const ws = connect(env.handler);
    await env.chat(ws, FACT);
    env.state.trim = { toJSON() { throw new Error("disk full"); } };
    await env.chat(ws, "Next topic, please continue.").catch(() => {});
    assert.match(JSON.stringify(getSession(ws.ids()[0]).messages), /5433/);
  });

  test("after /summarize", async (t) => {
    const env = setup(t);
    const ws = connect(env.handler);
    await env.chat(ws, FACT);
    await env.chat(ws, "Next topic, please continue.");
    await ws.emit({ type: "summarize" });
    assert.match(await env.chat(ws, "What was my database port?"), /5433/);
  });

  test("after a reconnect: the same session goes on, with a short recap and the lookup", async (t) => {
    const env = setup(t);
    const first = await longChat(env);
    const [id] = first.ids();
    first.close();

    const second = connect(env.handler);
    const [temporary] = second.ids();
    await second.emit({ type: "restore_session", id });
    assert.equal(second.ids().at(-1), id);
    assert.equal(getSession(temporary), null, "the empty session of the new connection is gone");
    const context = await env.chat(second, "What was my database port?");
    assert.match(context, /goal: set up the database/);
    assert.match(context, /5433/);
    assert.doesNotMatch(await env.chat(second, "Thanks a lot."), /You are resuming/, "the recap is sent once");
  });

  test("after a resumed session", async (t) => {
    const env = setup(t);
    const first = await longChat(env);
    const [id] = first.ids();
    first.close();
    const second = connect(env.handler);
    await second.emit({ type: "resume_session", id });
    assert.match(await env.chat(second, "What was my database port?"), /5433/);
  });

  test("in a branch of the chat", async (t) => {
    const env = setup(t);
    const ws = connect(env.handler);
    await env.chat(ws, FACT);
    await ws.emit({ type: "branch_conversation" });
    assert.match(await env.chat(ws, "What was my database port?"), /5433/);
  });

  test("another session's old messages are not mixed in", async (t) => {
    const env = setup(t);
    const first = await longChat(env);
    first.close();
    const other = connect(env.handler);
    await env.chat(other, "Tell me about tea and coffee.");
    const [otherId] = other.ids();
    env.state.trim = "- tea";
    await env.chat(other, "Go on with tea.");
    other.close();
    const third = await longChat(env);
    await third.emit({ type: "resume_session", id: otherId });
    assert.doesNotMatch(await env.chat(third, "What was my database port?"), /5433/);
  });
});

describe("restore_session keeps private and running chats safe", () => {
  test("a chat from a local model does not go to a cloud model by itself", async (t) => {
    const provider = { name: "llamacpp", model: "local-model", contextWindow: 32_768 };
    const env = setup(t, { provider });
    const first = await longChat(env);
    const [id] = first.ids();
    first.close();
    Object.assign(provider, { name: "anthropic", model: "claude-haiku-4-5" });
    const second = connect(env.handler);
    await second.emit({ type: "restore_session", id });
    assert.notEqual(second.ids().at(-1), id);
    assert.equal(await env.chat(second, "What was my database port?"), "");
  });

  test("an unknown id, or a chat that already has messages, changes nothing", async (t) => {
    const env = setup(t);
    const first = await longChat(env);
    const [id] = first.ids();
    first.close();
    const second = connect(env.handler);
    await second.emit({ type: "restore_session", id: "no-such-session" });
    await env.chat(second, "A new chat starts here.");
    await second.emit({ type: "restore_session", id });
    assert.equal(second.ids().length, 1);
  });
});
