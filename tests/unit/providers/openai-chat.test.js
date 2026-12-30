import "#require-box";
import { describe, test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import logger from "../../../lib/helpers/logger.js";
import { toOpenAIMessages, postChatStream } from "../../../lib/agent/providers/openai-chat.js";

afterEach(() => mock.restoreAll());

const img = (data = "QUJD") => ({ type: "image", source: { media_type: "image/png", data } });

describe("toOpenAIMessages", () => {
  test("starts with the system prompt", () => {
    assert.deepEqual(toOpenAIMessages([], "sys", true)[0], { role: "system", content: "sys" });
  });

  test("userImagesOnly drops images outside user messages", () => {
    const msgs = [{ role: "assistant", content: [{ type: "text", text: "a" }, img()] }];
    assert.equal(toOpenAIMessages(msgs, "s", true, { userImagesOnly: true })[1].content, "a");
    assert.equal(toOpenAIMessages(msgs, "s", true, {})[1].content.length, 2);
  });

  test("maxImageB64 drops oversized images and images with no data", () => {
    const warns = [];
    mock.method(logger, "warn", (m) => warns.push(m));
    const msgs = [{ role: "user", content: [{ type: "text", text: "a" }, img("x".repeat(9)), img("ok"), { type: "image", source: {} }] }];
    const out = toOpenAIMessages(msgs, "s", true, { maxImageB64: 8, label: "ds" })[1].content;
    assert.equal(out.length, 2);
    assert.equal(out[1].image_url.url, "data:image/png;base64,ok");
    assert.match(warns[0], /\[ds\] skipping oversized image/);
  });

  test("toolImages describe vs attach", () => {
    const msgs = [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: [img()] }] }];
    assert.deepEqual(toOpenAIMessages(msgs, "s", true, { toolImages: "describe" }).slice(1), [{ role: "tool", tool_call_id: "t", content: "[image processed]" }]);
    const attached = toOpenAIMessages(msgs, "s", true, {}).slice(1);
    assert.equal(attached[0].content, "[image attached]");
    assert.equal(attached[1].role, "user");
    assert.equal(toOpenAIMessages(msgs, "s", false, {})[1].content, "No result");
  });

  test("reasoningOnToolCalls adds an empty reasoning_content to tool calls", () => {
    const msgs = [{ role: "assistant", content: [{ type: "tool_use", id: "t", name: "n", input: {} }] }];
    assert.equal(toOpenAIMessages(msgs, "s", true, { reasoningOnToolCalls: true })[1].reasoning_content, "");
    assert.equal("reasoning_content" in toOpenAIMessages(msgs, "s", true, {})[1], false);
  });
});

describe("postChatStream", () => {
  test("posts JSON with the headers and returns the response", async () => {
    let seen;
    mock.method(globalThis, "fetch", async (url, opts) => { seen = { url, opts }; return { ok: true }; });
    let controller;
    const res = await postChatStream({ url: "http://x/chat/completions", headers: { Authorization: "Bearer k" }, body: { a: 1 }, setAbort: (c) => { controller = c; }, timeoutMs: 1000 });
    assert.deepEqual(res, { ok: true });
    assert.equal(seen.opts.method, "POST");
    assert.deepEqual(seen.opts.headers, { "Content-Type": "application/json", Authorization: "Bearer k" });
    assert.equal(seen.opts.body, '{"a":1}');
    assert.ok(controller instanceof AbortController);
  });

  test("a timeout marks the error isTimeout", async () => {
    mock.method(globalThis, "fetch", (url, opts) => new Promise((_, reject) => {
      opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    await assert.rejects(postChatStream({ url: "u", body: {}, setAbort: () => {}, timeoutMs: 10 }), (e) => e.isTimeout === true);
  });

  test("a user abort is not a timeout", async () => {
    mock.method(globalThis, "fetch", (url, opts) => new Promise((_, reject) => {
      opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    let controller;
    const p = postChatStream({ url: "u", body: {}, setAbort: (c) => { controller = c; }, timeoutMs: 10000 });
    controller.abort();
    await assert.rejects(p, (e) => e.name === "AbortError" && !e.isTimeout);
  });
});
