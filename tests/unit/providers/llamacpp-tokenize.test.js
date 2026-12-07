import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { measureRequestTokens, fitToolsToContext, calibratedRequestEstimator } from "../../../lib/agent/providers/llamacpp.js";

const okJson = (body) => ({ ok: true, json: async () => body });

describe("measureRequestTokens: exact count from llama-server /tokenize", () => {
  test("posts the request JSON to /tokenize and returns the real token count", async () => {
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return okJson({ tokens: new Array(1234).fill(1) }); };
    const n = await measureRequestTokens("http://127.0.0.1:9999", { messages: [{ role: "user", content: "hi" }], tools: [] }, { fetchImpl });
    assert.equal(n, 1234);
    assert.equal(calls[0].url, "http://127.0.0.1:9999/tokenize");
    assert.equal(typeof calls[0].body.content, "string");
    assert.ok(calls[0].body.content.includes("hi"));
  });

  test("images are not sent as text; each one adds the flat allowance", async () => {
    let sent = "";
    const fetchImpl = async (_url, init) => { sent = JSON.parse(init.body).content; return okJson({ tokens: [1, 2, 3] }); };
    const img = "data:image/png;base64," + "A".repeat(50_000);
    const n = await measureRequestTokens("http://x", { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: img } }] }], tools: [] }, { fetchImpl });
    assert.equal(n, 3 + 1024);
    assert.ok(!sent.includes("AAAA"));
  });

  test("returns null when the server fails, so the caller falls back to the estimate", async () => {
    assert.equal(await measureRequestTokens("http://x", { messages: [], tools: [] }, { fetchImpl: async () => { throw new Error("down"); } }), null);
    assert.equal(await measureRequestTokens("http://x", { messages: [], tools: [] }, { fetchImpl: async () => ({ ok: false, json: async () => ({}) }) }), null);
    assert.equal(await measureRequestTokens("http://x", { messages: [], tools: [] }, { fetchImpl: async () => okJson({ nope: 1 }) }), null);
  });
});

describe("request estimate uses ceil(chars / 3), not an OpenAI tokenizer", () => {
  test("fitToolsToContext default estimate is ceil(JSON chars / 3)", () => {
    const messages = [{ role: "system", content: "x".repeat(299) }];
    const r = fitToolsToContext(messages, [], 0);
    assert.equal(r.estimatedTokens, Math.ceil(JSON.stringify({ messages, tools: [] }).length / 3));
  });
});

describe("calibratedRequestEstimator: scales the rough count by the real one", () => {
  const value = { messages: [{ role: "user", content: "x".repeat(600) }], tools: [] };
  const rough = Math.ceil(JSON.stringify(value).length / 3);

  test("the full request maps to the measured count", () => {
    const estimate = calibratedRequestEstimator(rough * 2, value);
    assert.equal(estimate(value), rough * 2);
  });

  test("a smaller request is scaled by the same ratio", () => {
    const estimate = calibratedRequestEstimator(rough / 2, value);
    const half = { messages: [{ role: "user", content: "x".repeat(300) }], tools: [] };
    assert.equal(estimate(half), Math.ceil(Math.ceil(JSON.stringify(half).length / 3) * 0.5));
  });

  test("no measurement keeps the plain chars / 3 estimate", () => {
    assert.equal(calibratedRequestEstimator(null, value)(value), rough);
  });
});
