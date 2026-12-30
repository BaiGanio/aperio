import "#require-box";
import { describe, test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import logger from "../../../lib/helpers/logger.js";

const EMPTY_CACHE = mkdtempSync(join(tmpdir(), "aperio-prefix-bench-test-"));
let runPrefixBench, formatPrefixReport, reuseRatio;
let prevCache;

before(async () => {
  prevCache = process.env.LLAMA_CACHE;
  process.env.LLAMA_CACHE = EMPTY_CACHE;
  for (const level of ["info", "warn", "error", "debug"]) mock.method(logger, level, () => {});
  ({ runPrefixBench, formatPrefixReport, reuseRatio } = await import("../../../lib/helpers/prefixBench.js"));
});

after(() => {
  mock.restoreAll();
  if (prevCache === undefined) delete process.env.LLAMA_CACHE; else process.env.LLAMA_CACHE = prevCache;
  rmSync(EMPTY_CACHE, { recursive: true, force: true });
});

const PROVIDER = { name: "llamacpp", model: "gemma4:e4b", llamacppBaseURL: "http://127.0.0.1:18433", baseURL: "http://127.0.0.1:18433/v1", contextWindow: 32768, vision: false };
const sse = (json) => `data: ${JSON.stringify(json)}\n\n`;

function mockServer(timingsFor) {
  let n = 0;
  return async (url) => {
    const u = String(url);
    if (u.endsWith("/health")) return { ok: true, status: 200, text: async () => "" };
    if (!u.endsWith("/chat/completions")) return { ok: false, status: 404, text: async () => "" };
    const timings = timingsFor(n++);
    const enc = new TextEncoder();
    const chunks = [
      sse({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] }),
      sse({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { input_tokens: 10, output_tokens: 1 }, timings }),
      "data: [DONE]\n\n",
    ];
    return { ok: true, status: 200, text: async () => "", body: new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(enc.encode(x)); c.close(); } }) };
  };
}

describe("prefix bench", () => {
  test("reuseRatio is cache_n / (cache_n + prompt_n), null when unknown", () => {
    assert.equal(reuseRatio({ cache_n: 900, prompt_n: 100 }), 0.9);
    assert.equal(reuseRatio({ cache_n: 0, prompt_n: 0 }), null);
    assert.equal(reuseRatio(null), null);
  });

  test("reports per-turn latency and KV reuse over N runs, and counts stable runs", async () => {
    const seen = [];
    const result = await runPrefixBench({
      provider: PROVIDER,
      system: "You are Aperio.",
      runs: 2,
      fetchImpl: mockServer((i) => (i % 3 === 0 ? { cache_n: 0, prompt_n: 1000 } : { cache_n: 950, prompt_n: 50 })),
      onTurn: (info) => seen.push(`${info.run}.${info.turn}`),
    });
    assert.deepEqual(seen, ["1.1", "1.2", "1.3", "2.1", "2.2", "2.3"]);
    assert.equal(result.runs, 2);
    assert.equal(result.stableRuns, 2);
    assert.equal(result.turns.length, 3);
    assert.equal(result.turns[0].latency.n, 2);
    assert.deepEqual(result.turns[0].reuse, { n: 2, mean: 0, stdev: 0, min: 0, max: 0 });
    assert.equal(result.turns[1].reuse.mean, 0.95);
    assert.ok(result.turns.every((t) => t.latency.maxMs >= t.latency.meanMs));
  });

  test("a failed request stops the bench loudly and restores the global fetch", async () => {
    const before = globalThis.fetch;
    const ok = mockServer(() => ({ cache_n: 0, prompt_n: 10 }));
    await assert.rejects(runPrefixBench({
      provider: PROVIDER, system: "x", runs: 1,
      fetchImpl: async (url, init) => { if (String(url).endsWith("/chat/completions")) throw new Error("boom"); return ok(url, init); },
    }), /run 1 turn 1: request failed: boom/);
    assert.equal(globalThis.fetch, before);
  });

  test("a llama-server that is down stops the bench with the loop's message", async () => {
    await assert.rejects(runPrefixBench({
      provider: PROVIDER, system: "x", runs: 1,
      fetchImpl: async () => { throw new Error("Connection refused"); },
    }), /no request reached llama-server \(.*not running/s);
  });

  test("an HTTP error from llama-server is a failure, not a fast turn", async () => {
    const ok = mockServer(() => ({ cache_n: 0, prompt_n: 10 }));
    await assert.rejects(runPrefixBench({
      provider: PROVIDER, system: "x", runs: 1,
      fetchImpl: async (url, init) => (String(url).endsWith("/chat/completions") ? { ok: false, status: 500, text: async () => "boom" } : ok(url, init)),
    }), /request failed: HTTP 500/);
  });

  test("the report shows the stable-run count and every turn", async () => {
    const result = await runPrefixBench({
      provider: PROVIDER, system: "You are Aperio.", runs: 1,
      fetchImpl: mockServer(() => ({ cache_n: 90, prompt_n: 10 })),
    });
    const text = formatPrefixReport(result, { model: "test-model" });
    assert.match(text, /test-model/);
    assert.match(text, /1\/1 runs/);
    assert.match(text, /\| 3 \|/);
    assert.match(text, /90\.0 %/);
  });
});
