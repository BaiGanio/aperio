const round4 = (x) => Math.round(x * 10_000) / 10_000;

function mean(xs) {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdev(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

export function hitRateAtK(rows, k) {
  if (rows.length === 0) throw new Error("hitRateAtK: no queries");
  let hits = 0;
  for (const row of rows) {
    if (!row.expectedTitles?.length) throw new Error(`hitRateAtK: query "${row.id}" has no expectedTitles`);
    const top = new Set(row.titles.slice(0, k));
    if (row.expectedTitles.some((t) => top.has(t))) hits++;
  }
  return hits / rows.length;
}

export function latencyStats(durationsMs, loopLagMaxMs = []) {
  if (durationsMs.length === 0) throw new Error("latencyStats: no latency samples");
  const sorted = [...durationsMs].sort((a, b) => a - b);
  const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
  return {
    n: durationsMs.length,
    meanMs: mean(durationsMs),
    stdevMs: stdev(durationsMs),
    p95Ms: p95,
    maxMs: sorted.at(-1),
    maxEventLoopLagMs: loopLagMaxMs.length ? Math.max(...loopLagMaxMs) : 0,
  };
}

export function summarize(values) {
  if (values.length === 0) throw new Error("summarize: no values");
  return {
    n: values.length,
    mean: round4(mean(values)),
    stdev: round4(stdev(values)),
    min: Math.min(...values),
    max: Math.max(...values),
  };
}
