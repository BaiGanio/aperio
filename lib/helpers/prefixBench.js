import { monitorEventLoopDelay } from "node:perf_hooks";
import { runLlamaCppLoop, requestPrefixHash } from "../agent/providers/llamacpp.js";
import { latencyStats, summarize } from "./evalMetrics.js";

export const DEFAULT_TURNS = Object.freeze([
  "Hello! In one sentence, what can you help me with?",
  "My cat is called Pixel and she is 4 years old. Please keep that in mind.",
  "Thanks. In one short sentence: what is my cat called?",
]);

export const DEFAULT_TOOLS = Object.freeze([
  { type: "function", function: { name: "recall", description: "Search the user's saved memories.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
  { type: "function", function: { name: "remember", description: "Save a durable fact about the user.", parameters: { type: "object", properties: { content: { type: "string" } }, required: ["content"] } } },
]);

const TOOL_RESULT = "ok";

function plainAdapter() {
  return {
    createState: () => ({}),
    processDelta: (delta) => ({ contentToken: delta?.content ?? "" }),
    thinks: false,
    stripReasoning: (s) => s,
  };
}

export function reuseRatio(timings) {
  const cached = Number(timings?.cache_n);
  const read = Number(timings?.prompt_n);
  if (!Number.isFinite(cached) || !Number.isFinite(read) || cached + read <= 0) return null;
  return cached / (cached + read);
}

export async function runPrefixBench({ provider, system, runs = 5, turns = DEFAULT_TURNS, tools = DEFAULT_TOOLS, fetchImpl = globalThis.fetch, onTurn = () => {} }) {
  if (!(runs >= 1)) throw new Error("prefix bench: runs must be at least 1");
  if (!turns.length) throw new Error("prefix bench: no turns");
  const perTurn = turns.map(() => ({ durations: [], lags: [], reuse: [] }));
  let stableRuns = 0;

  const realFetch = globalThis.fetch;
  let bodies = [];
  let failure = null;
  globalThis.fetch = async (url, init) => {
    const chat = String(url).endsWith("/chat/completions");
    if (chat && init?.body) bodies.push(JSON.parse(init.body));
    try {
      const res = await fetchImpl(url, init);
      if (chat && !res.ok) failure ??= `HTTP ${res.status}`;
      return res;
    } catch (err) {
      if (chat) failure ??= err.message;
      throw err;
    }
  };
  try {
    for (let run = 0; run < runs; run++) {
      let timings = null;
      const ctx = {
        observeTimings: (measured) => { timings = measured; },
        provider,
        callTool: async () => TOOL_RESULT,
        getSystemPrompt: () => system,
        getOpenAiTools: () => [...tools],
        reasoningAdapter: plainAdapter(),
        state: { noTools: false, thinks: false },
      };
      const messages = [];
      bodies = [];
      for (const [i, text] of turns.entries()) {
        messages.push({ role: "user", content: text });
        const before = messages.length;
        const sent = bodies.length;
        timings = null;
        const lag = monitorEventLoopDelay({ resolution: 10 });
        lag.enable();
        const t0 = performance.now();
        let answer;
        try {
          answer = await runLlamaCppLoop(messages, { send() {} }, {}, undefined, () => {}, ctx);
        } finally {
          lag.disable();
        }
        const ms = performance.now() - t0;
        const where = `prefix bench: run ${run + 1} turn ${i + 1}`;
        if (failure) throw new Error(`${where}: request failed: ${failure}`);
        if (bodies.length === sent) throw new Error(`${where}: no request reached llama-server (${String(answer).slice(0, 120)})`);
        if (messages.length === before) messages.push({ role: "assistant", content: [{ type: "text", text: answer }] });
        const reuse = reuseRatio(timings);
        perTurn[i].durations.push(ms);
        perTurn[i].lags.push(lag.max / 1e6);
        if (reuse !== null) perTurn[i].reuse.push(reuse);
        onTurn({ run: run + 1, turn: i + 1, ms, reuse, timings, answer });
      }
      const hashes = bodies.map(requestPrefixHash);
      if (hashes.length && hashes.every((h) => h === hashes[0])) stableRuns++;
    }
  } finally {
    globalThis.fetch = realFetch;
  }

  return {
    runs,
    stableRuns,
    turns: perTurn.map((t, i) => ({
      turn: i + 1,
      latency: latencyStats(t.durations, t.lags),
      reuse: t.reuse.length ? summarize(t.reuse) : null,
    })),
  };
}

const sec = (ms) => `${(ms / 1000).toFixed(2)} s`;
const pct = (x) => `${(x * 100).toFixed(1)} %`;

export function formatPrefixReport(result, { model = "" } = {}) {
  const lines = [];
  lines.push(`Prefix bench${model ? ` — ${model}` : ""} — ${result.runs} run(s)`);
  lines.push(`Same system + tools bytes on every request: ${result.stableRuns}/${result.runs} runs`);
  lines.push("");
  lines.push("| Turn | Time mean | Spread (sd) | Max | Max loop lag | KV reuse mean | Reuse min–max |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const t of result.turns) {
    const r = t.reuse;
    lines.push(`| ${t.turn} | ${sec(t.latency.meanMs)} | ${sec(t.latency.stdevMs)} | ${sec(t.latency.maxMs)} | ${t.latency.maxEventLoopLagMs.toFixed(0)} ms | ${r ? pct(r.mean) : "n/a"} | ${r ? `${pct(r.min)}–${pct(r.max)}` : "n/a"} |`);
  }
  lines.push("");
  lines.push("KV reuse = cache_n / (cache_n + prompt_n) from llama-server's timings, for the last request of the turn.");
  lines.push("Turn 1 of run 2+ can reuse the previous run's system prompt: the server keeps its cache between runs.");
  return lines.join("\n");
}
