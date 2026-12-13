import { describe, test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import logger from "../../../lib/helpers/logger.js";
import { estimateTokens } from "../../../lib/memory/tokenCount.js";
import { TURN_CONTEXT, RECALLED_IDS } from "../../../lib/agent/user-turn.js";
import { SYNTHETIC_USER } from "../../../lib/agent/tool-profiles.js";
import {
  BudgetError, planBudget, capToolResult, capStoredToolResults, fitHistory, estimateMsgTokens, estimateTotalTokens,
  hasImageContent,
} from "../../../lib/context/trim.js";
import { applyTurnBudget } from "../../../lib/agent/turn-budget.js";

const MARKS = { trimAtPct: 85, trimToPct: 60 };
const user = (content) => ({ role: "user", content });
const call = (id, name = "recall") => ({ role: "assistant", content: [{ type: "tool_use", id, name, input: {} }] });
const result = (id, content) => ({ role: "tool", content: [{ type: "tool_result", tool_use_id: id, content }] });
const userResult = (id, content) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] });
const answer = (content) => ({ role: "assistant", content });
const resultText = (m) => m.content[0].content;

function assertNoOrphan(history) {
  const open = new Set();
  for (const m of history) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b?.type === "tool_use") open.add(b.id);
      if (b?.type === "tool_result") assert.ok(open.has(b.tool_use_id), `orphan tool result ${b.tool_use_id}`);
    }
  }
}

describe("capToolResult (v1 capToolResults)", () => {
  const { usable, toolResultMax: max } = planBudget({ contextWindow: 32768, prefixTokens: 1400, outputReserve: 2048, toolResultPct: 25 });

  test("v1 1: a result over 25 % of the usable window is cut to head + tail with a mark", () => {
    const body = "PASS first line\n" + "noise\n".repeat(40000) + "FAIL summary at the very end\n";
    assert.ok(estimateTokens(body) > max, "fixture must exceed the budget");
    const out = capToolResult(body, max);
    assert.ok(estimateTokens(out) <= max, `capped to budget, got ${estimateTokens(out)}`);
    assert.match(out, /PASS first line/, "keeps the head");
    assert.match(out, /FAIL summary at the very end/, "keeps the tail verdict");
    assert.match(out, /truncated to fit context/, "marks the cut");
  });

  test("v1 2: a small result is the same string; a history below the mark is the same array", () => {
    const small = "ok, done";
    assert.equal(capToolResult(small, max), small);
    const history = [user("hi"), call("t1"), result("t1", small)];
    const r = fitHistory(history, { usable, ...MARKS });
    assert.equal(r.history, history, "no change: identity");
    assert.equal(r.trimmed, false);
    assert.equal(r.dropped, 0);
  });

  test("v1 3: a capped result survives the budget on a 32k window (the original bug)", () => {
    const body = "PASS\n".repeat(40000) + "VERDICT: 2 failed\n";
    const raw = [user("run npm run test:ci"), call("t1", "run_shell"), result("t1", body)];
    assert.throws(() => fitHistory(raw, { usable, ...MARKS }), (e) => e instanceof BudgetError && e.code === "context_full");
    const capped = [raw[0], raw[1], result("t1", capToolResult(body, max))];
    const out = fitHistory(capped, { usable, ...MARKS }).history;
    const tool = out.find((m) => m.role === "tool");
    assert.ok(tool, "the result is kept");
    assert.match(resultText(tool), /VERDICT: 2 failed/, "the verdict reaches the model");
  });
});

describe("capStoredToolResults: cut once, when stored", () => {
  test("cuts the stored block in place, keeps the message object and its symbols", () => {
    const msg = result("t1", "HEAD " + "r".repeat(9000) + " TAIL-VERDICT");
    msg[SYNTHETIC_USER] = true;
    const history = [user("find it"), call("t1"), msg];
    assert.equal(capStoredToolResults(history, 500), 1);
    assert.equal(history[2], msg, "same message object");
    assert.equal(msg[SYNTHETIC_USER], true, "symbol kept");
    assert.ok(estimateTokens(resultText(msg)) <= 500);
    assert.match(resultText(msg), /TAIL-VERDICT/);
  });

  test("the stored bytes never change after the first cut, even when the cap shrinks later", () => {
    const history = [user("find it"), call("t1"), userResult("t1", "x".repeat(9000)), call("t2"), userResult("t2", "small")];
    capStoredToolResults(history, 800);
    const first = resultText(history[2]);
    assert.equal(capStoredToolResults(history, 100), 0, "nothing new to cut");
    assert.equal(resultText(history[2]), first);
    assert.equal(resultText(history[4]), "small", "a block seen once is never cut later");
  });
});

describe("fitHistory: whole turns, oldest first", () => {
  test("v1 4: a tool call and its result go together, never an orphan at the head", () => {
    const big = "x".repeat(20000);
    const history = [
      user("start"), call("a", "run_shell"), result("a", big), call("b", "run_shell"), result("b", big), answer("done"),
      user("final question"),
    ];
    const r = fitHistory(history, { usable: 8000, ...MARKS });
    assert.equal(r.trimmed, true);
    assert.deepEqual(r.history, [user("final question")]);
    assert.equal(r.dropped, 6);
    assertNoOrphan(r.history);
  });

  test("v1 5: under pressure the freshest tool pair survives with its call (both result shapes)", () => {
    for (const shape of [result, userResult]) {
      const big = "x".repeat(12000);
      const history = [
        user("check issue 49"), call("a", "fetch"), shape("a", big), answer("it is long"),
        user("check it again"), call("b", "fetch"), shape("b", "FRESH ISSUE BODY 49"),
      ];
      const r = fitHistory(history, { usable: 4000, ...MARKS });
      assert.ok(r.history.some((m) => Array.isArray(m.content) && m.content[0]?.content === "FRESH ISSUE BODY 49"), "freshest result kept");
      assert.ok(r.history.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "tool_use" && b.id === "b")), "its call kept too");
      assert.equal(r.history[0], history[4], "the kept history starts at the user's own message");
      assertNoOrphan(r.history);
    }
  });

  test("a tool result in the user role or a synthetic user message never starts a turn", () => {
    const synthetic = { role: "user", content: [{ type: "tool_result", tool_use_id: "p1", content: "preflight " + "p".repeat(900) }], [SYNTHETIC_USER]: true };
    const history = [user("old " + "o".repeat(600)), answer("a".repeat(600)), user("now"), call("p1"), synthetic, call("t1"), userResult("t1", "r".repeat(900))];
    const r = fitHistory(history, { usable: 1000, ...MARKS });
    assert.equal(r.dropped, 2, "only the old turn goes");
    assert.equal(r.history[0], history[2]);
  });

  test("at 100 % full the next call fits; dropped and pct are exact", () => {
    const turn = (i) => [user(`q${i} ` + "w".repeat(297)), answer(`a${i} ` + "w".repeat(297))];
    const history = Array.from({ length: 10 }, (_, i) => turn(i)).flat();
    const usable = 2000;
    assert.equal(estimateTotalTokens(history), 2000);
    const r = fitHistory(history, { usable, ...MARKS });
    assert.equal(r.trimmed, true);
    assert.equal(r.pct, 100, "pct = fill before the trim");
    assert.equal(r.dropped, 8, "drops 4 whole turns: 2000 → 1200 = 60 %");
    assert.ok(estimateTotalTokens(r.history) <= usable * 0.6);
    assert.deepEqual(r.history, history.slice(8));
  });

  test("the current turn is never dropped, even when it alone is over TRIM_TO", () => {
    const history = [user("old"), answer("o".repeat(150)), user("now " + "z".repeat(2400))];
    const r = fitHistory(history, { usable: 1000, ...MARKS });
    assert.deepEqual(r.history, [history[2]]);
  });

  test("a big user message that alone is over usable: context_full, never a silent cut", () => {
    const history = [user("old"), answer("ok"), user("y".repeat(9000))];
    assert.throws(() => fitHistory(history, { usable: 1000, ...MARKS }), (e) => e instanceof BudgetError && e.code === "context_full");
  });

  test("just below TRIM_AT: unchanged (hysteresis); at TRIM_AT: trimmed", () => {
    const below = [user("a".repeat(3 * 42)), answer("b".repeat(3)), user("c".repeat(3 * 42))];
    assert.equal(estimateTotalTokens(below), 85);
    assert.equal(fitHistory(below, { usable: 101, ...MARKS }).history, below);
    assert.equal(fitHistory(below, { usable: 100, ...MARKS }).trimmed, true);
  });

  test("empty history: nothing to do", () => {
    const r = fitHistory([], { usable: 1000, ...MARKS });
    assert.deepEqual(r, { history: [], dropped: 0, pct: 0, trimmed: false });
  });

  test("estimateMsgTokens counts text, tool calls, tool results and the turn context", () => {
    assert.equal(estimateMsgTokens(answer("abcdef")), 2);
    const c = call("c1", "remember");
    assert.equal(estimateMsgTokens(c), estimateTokens(JSON.stringify({})));
    assert.equal(estimateMsgTokens(result("c1", "abcdef")), 2);
    const u = user("abc");
    u[TURN_CONTEXT] = "x".repeat(300);
    assert.equal(estimateMsgTokens(u), estimateTokens("x".repeat(300) + "\n\n" + "abc"));
  });

  test("estimateMsgTokens counts the model's old thinking only when the provider sends it back", () => {
    const thought = { ...answer("abcdef"), reasoning_content: "x".repeat(300) };
    assert.equal(estimateMsgTokens(thought), 2);
    assert.equal(estimateMsgTokens(thought, 1, { reasoning: true }), estimateTokens("abcdef\n\n" + "x".repeat(300)));
    assert.equal(
      estimateTotalTokens([user("abc"), thought], 1, { reasoning: true }),
      estimateMsgTokens(user("abc")) + estimateMsgTokens(thought, 1, { reasoning: true }),
    );
  });

  test("fitHistory trims when old thinking the provider sends back fills the window", () => {
    const history = [user("q1"), { ...answer("a1"), reasoning_content: "x".repeat(3000) }, user("q2")];
    assert.equal(fitHistory(history, { usable: 1000, ...MARKS }).trimmed, false);
    const r = fitHistory(history, { usable: 1000, ...MARKS, reasoning: true });
    assert.equal(r.trimmed, true);
    assert.deepEqual(r.history, [user("q2")]);
  });

  test("fuzz: 200 random histories → no orphan, oldest turns first, current turn kept, ≤ TRIM_TO or only the current turn left", () => {
    let seed = 13;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let k = 0; k < 200; k++) {
      const history = [];
      const turns = 1 + rnd(12);
      for (let t = 0; t < turns; t++) {
        history.push(user(`u${k}.${t} ` + "u".repeat(rnd(600))));
        for (let c = rnd(3); c > 0; c--) {
          const id = `c${k}.${t}.${c}`;
          history.push(call(id), (rnd(2) ? result : userResult)(id, "r".repeat(rnd(900))));
        }
        if (rnd(2)) history.push(answer("a".repeat(rnd(400))));
      }
      const lastUser = history.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
      const usable = 300 + rnd(2000);
      let r;
      try {
        r = fitHistory(history, { usable, ...MARKS });
      } catch (e) {
        assert.equal(e.code, "context_full");
        assert.ok(estimateTotalTokens(history.slice(lastUser)) > usable, "context_full only when the current turn alone is too big");
        continue;
      }
      assertNoOrphan(r.history);
      assert.deepEqual(r.history, history.slice(r.dropped), "only a front slice is removed");
      assert.ok(r.dropped <= lastUser, "the current turn is kept");
      assert.equal(typeof (r.history[0]?.content ?? ""), "string", "the kept history starts at a user's own message");
      if (r.trimmed) assert.ok(estimateTotalTokens(r.history) <= usable * 0.6 || r.dropped === lastUser);
      else assert.ok(estimateTotalTokens(history) < usable * 0.85 || lastUser === 0, "no trim only below the mark, or nothing older to drop");
    }
  });
});

describe("planBudget", () => {
  test("usable = contextWindow - prefix - reserve; the tool-result cap comes from the same place", () => {
    assert.deepEqual(planBudget({ contextWindow: 8192, prefixTokens: 1392, outputReserve: 2048, toolResultPct: 25 }), { usable: 4752, toolResultMax: 1188 });
  });

  test("a prefix too big for the window still leaves the reserve for history; the prompt fallbacks do the rest", () => {
    assert.equal(planBudget({ contextWindow: 4096, prefixTokens: 9000, outputReserve: 1024, toolResultPct: 25 }).usable, 1024);
  });
});

describe("applyTurnBudget: one trim, one event, on the stored history", () => {
  const quiet = () => ({ info: mock.fn(), warn: mock.fn() });

  test("cuts the stored array in place, keeps the kept objects and their symbols, sends one event", async () => {
    const old = [user("old " + "o".repeat(3000)), answer("a".repeat(3000))];
    const now = user("now");
    now[TURN_CONTEXT] = "Memories that may help";
    now[RECALLED_IDS] = ["m1"];
    const messages = [...old, now];
    const events = [];
    const shed = [];
    const log = quiet();
    const r = await applyTurnBudget(messages, {
      contextWindow: 4096, prefixTokens: 500, emitter: { send: (e) => events.push(e) }, logger: log,
      onShed: (s) => shed.push(s),
    });
    assert.equal(r.dropped, 2);
    assert.deepEqual(messages, [now]);
    assert.equal(messages[0], now);
    assert.equal(messages[0][TURN_CONTEXT], "Memories that may help");
    assert.deepEqual(messages[0][RECALLED_IDS], ["m1"]);
    assert.deepEqual(events.map((e) => e.type), ["context_trimmed"]);
    assert.equal(events[0].dropped, 2);
    assert.equal(shed.length, 1);
    assert.deepEqual(shed[0].droppedMessages, old);
    assert.equal(log.info.mock.callCount(), 1);
  });

  test("a tool result cut with no turn dropped is still a shed: its middle is no longer seen by the model", async () => {
    const messages = [user("read it"), call("t1"), result("t1", "y".repeat(40_000))];
    const shed = [];
    const events = [];
    const r = await applyTurnBudget(messages, {
      contextWindow: 32768, prefixTokens: 500, emitter: { send: (e) => events.push(e) }, logger: quiet(), onShed: (s) => shed.push(s),
    });
    assert.equal(r.dropped, 0);
    assert.equal(shed.length, 1);
    assert.equal(shed[0].cappedToolResults, 1);
    assert.equal(shed[0].dropped, 0);
    assert.deepEqual(events, [], "no context_trimmed: no message was dropped");
    await applyTurnBudget(messages, { contextWindow: 32768, prefixTokens: 500, logger: quiet(), onShed: (s) => shed.push(s) });
    assert.equal(shed.length, 1, "cut once: the next call sees nothing new");
  });

  test("a throwing observer fails open: the trim still happens", async () => {
    const messages = [user("old " + "o".repeat(3000)), answer("a".repeat(3000)), user("now")];
    const log = quiet();
    const r = await applyTurnBudget(messages, {
      contextWindow: 4096, prefixTokens: 500, logger: log, onShed: () => { throw new Error("cache clear exploded"); },
    });
    assert.equal(r.dropped, 2);
    assert.equal(messages.length, 1);
    assert.equal(log.warn.mock.callCount(), 1);
  });

  test("below the mark: no event, no shed, the same array", async () => {
    const messages = [user("hi"), answer("hello"), user("again")];
    const copy = [...messages];
    const events = [];
    const r = await applyTurnBudget(messages, { contextWindow: 32768, prefixTokens: 500, emitter: { send: (e) => events.push(e) }, logger: quiet() });
    assert.equal(r.dropped, 0);
    assert.deepEqual(messages, copy);
    assert.equal(events.length, 0);
  });
});

const EMPTY_CACHE = mkdtempSync(join(tmpdir(), "aperio-turn-budget-test-"));
let runLlamaCppLoop;
let prevCache;

before(async () => {
  prevCache = process.env.LLAMA_CACHE;
  process.env.LLAMA_CACHE = EMPTY_CACHE;
  for (const level of ["info", "warn", "error", "debug"]) mock.method(logger, level, () => {});
  ({ runLlamaCppLoop } = await import("../../../lib/agent/providers/llamacpp.js"));
});

after(() => {
  mock.restoreAll();
  if (prevCache === undefined) delete process.env.LLAMA_CACHE; else process.env.LLAMA_CACHE = prevCache;
  rmSync(EMPTY_CACHE, { recursive: true, force: true });
});

const SYSTEM = "You are Aperio, a small local assistant that remembers.";
const TOOLS = [
  { type: "function", function: { name: "recall", description: "Search memories.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
];
const sse = (json) => `data: ${JSON.stringify(json)}\n\n`;
const DONE = "data: [DONE]\n\n";
const usage = { input_tokens: 10, output_tokens: 2 };
const reply = (text) => [
  sse({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }),
  sse({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage }),
  DONE,
];
const toolCall = (id) => [
  sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function", function: { name: "recall", arguments: '{"query":"pixel"}' } }] }, finish_reason: null }] }),
  sse({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage }),
  DONE,
];

function stream(chunks) {
  const enc = new TextEncoder();
  return new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(enc.encode(x)); c.close(); } });
}

describe("30-turn fake chat on a small window (llama.cpp loop)", () => {
  test("stored history stays bounded, no orphan, bytes extend call to call except after a trim, system byte-identical", async (t) => {
    const bodies = [];
    let n = 0;
    t.mock.method(globalThis, "fetch", async (url, init) => {
      const u = String(url);
      if (u.endsWith("/health")) return { ok: true, status: 200, text: async () => "" };
      if (u.endsWith("/chat/completions")) {
        bodies.push(JSON.parse(init.body));
        const k = n++;
        return { ok: true, status: 200, text: async () => "", body: stream(k % 3 === 0 ? toolCall(`c${k}`) : reply("answer " + "a".repeat(300))) };
      }
      return { ok: false, status: 404, text: async () => "Not found" };
    });
    const ctx = {
      provider: { name: "llamacpp", model: "gemma4:e4b", llamacppBaseURL: "http://127.0.0.1:18432", baseURL: "http://127.0.0.1:18432/v1", contextWindow: 4096, vision: false },
      callTool: async () => "r".repeat(600),
      getSystemPrompt: () => SYSTEM,
      getOpenAiTools: () => TOOLS,
      reasoningAdapter: { createState: () => ({}), processDelta: (d) => ({ contentToken: d?.content ?? "" }), thinks: false, stripReasoning: (s) => s },
      state: { noTools: false, thinks: false },
    };
    const events = [];
    const emitter = { send: (e) => events.push(e) };
    const messages = [];
    const usable = 4096 - estimateTokens(SYSTEM) - estimateTokens(JSON.stringify(TOOLS)) - 2048;
    for (let turn = 0; turn < 30; turn++) {
      messages.push(user(`turn ${turn} ` + "u".repeat(400)));
      const before = messages.length;
      const text = await runLlamaCppLoop(messages, emitter, {}, undefined, () => {}, ctx);
      if (messages.length === before) messages.push(answer(text));
      assert.ok(estimateTotalTokens(messages) < usable * 0.85 + 400, `turn ${turn}: stored history bounded (${estimateTotalTokens(messages)})`);
      assertNoOrphan(messages);
    }
    assert.equal(events.filter((e) => e.type === "error").length, 0, "no error");
    const trims = events.filter((e) => e.type === "context_trimmed");
    assert.ok(trims.length >= 2, `it trimmed (${trims.length})`);
    for (const e of trims) assert.ok(Number.isInteger(e.dropped) && e.dropped > 0 && e.pct >= 85);
    assert.ok(bodies.every((b) => b.messages[0].role === "system" && b.messages[0].content === bodies[0].messages[0].content), "system is byte-identical on every call");
    let extendsLast = 0;
    for (let i = 1; i < bodies.length; i++) {
      const prev = JSON.stringify(bodies[i - 1].messages).slice(0, -1);
      if (JSON.stringify(bodies[i].messages).startsWith(prev)) extendsLast++;
    }
    assert.equal(extendsLast, bodies.length - 1 - trims.length, "every call extends the last one, except the calls right after a trim");
  });
});

describe("scaled token guess", () => {
  test("capToolResult keeps more text at a lower scale and stays inside the scaled budget", () => {
    const body = "HEAD " + "n".repeat(30000) + " TAIL";
    const plain = capToolResult(body, 2000);
    const scaled = capToolResult(body, 2000, 0.7);
    assert.ok(scaled.length > plain.length);
    assert.ok(estimateTokens(scaled, 0.7) <= 2000);
    assert.match(scaled, /HEAD/);
    assert.match(scaled, /TAIL/);
  });

  test("a result that fits at the real scale is not cut", () => {
    const body = "x".repeat(6600);
    assert.notEqual(capToolResult(body, 2000), body);
    assert.equal(capToolResult(body, 2000, 0.8), body);
  });

  test("fitHistory trims less when the real count is lower than the guess", () => {
    const history = [user("a".repeat(3000)), answer("b".repeat(3000)), user("c".repeat(3000)), answer("d".repeat(3000)), user("now")];
    const usable = 4000;
    assert.equal(fitHistory(history, { usable, ...MARKS }).trimmed, true);
    assert.equal(fitHistory(history, { usable, ...MARKS, scale: 0.75 }).trimmed, false);
  });

  test("estimateTotalTokens scales every message", () => {
    const history = [user("a".repeat(300)), answer("b".repeat(300))];
    assert.equal(estimateTotalTokens(history, 0.5), 100);
    assert.equal(estimateTotalTokens(history), 200);
  });

  test("hasImageContent finds images in user content and in tool results", () => {
    assert.equal(hasImageContent([user("text only")]), false);
    assert.equal(hasImageContent([user([{ type: "image", source: { data: "x" } }])]), true);
    assert.equal(hasImageContent([userResult("t1", [{ type: "image", source: { data: "x" } }])]), true);
  });
});
