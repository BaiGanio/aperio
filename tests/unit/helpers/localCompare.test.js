import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { contextLabel, fitsOnMachine, formatComparison, parseCompareArgs, parseContextSize } from "../../../lib/helpers/localCompare.js";

const DEFAULTS = { models: ["a:Q4"], sizes: ["128K", "1M"] };

test("context sizes are read and shown in K and M", () => {
  for (const [text, size] of [["128K", 131072], ["256k", 262144], ["1M", 1048576], ["128000", 128000]]) assert.equal(parseContextSize(text), size);
  for (const text of ["128K", "512K", "1M", "128001"]) assert.equal(contextLabel(parseContextSize(text)), text);
  for (const text of ["", "0", "big", undefined]) assert.throws(() => parseContextSize(text), /not a context size/);
});

test("models and sizes come from the command, or from the defaults", () => {
  assert.deepEqual(parseCompareArgs([], DEFAULTS), { models: ["a:Q4"], sizes: [131072, 1048576] });
  assert.deepEqual(parseCompareArgs(["b:Q4", "--ctx", "256K,512K", "c:Q2"], DEFAULTS), { models: ["b:Q4", "c:Q2"], sizes: [262144, 524288] });
  assert.throws(() => parseCompareArgs(["--ctx"], DEFAULTS), /not a context size/);
});

test("a model is tight when little memory is left or swap grows, too slow under 5 tok/s, and a stopped run never fits", () => {
  assert.equal(fitsOnMachine({ engineGB: 10, totalGB: 32 }), "fits");
  assert.equal(fitsOnMachine({ engineGB: 27, totalGB: 32 }), "tight");
  assert.equal(fitsOnMachine({ engineGB: 10, totalGB: 32, swapGB: 1.5 }), "tight");
  assert.equal(fitsOnMachine({ engineGB: 27, totalGB: 32, swapGB: 2, writeTps: 2.4 }), "too slow");
  assert.equal(fitsOnMachine({ engineGB: 33, totalGB: 32 }), "no");
  assert.equal(fitsOnMachine({ engineGB: 10, totalGB: 32, stopped: "HTTP 500" }), "no");
});

test("the table shows a missing number as a dash and the reason of a stop", () => {
  const table = formatComparison([
    { model: "a", ctx: 131072, engineGB: 8, realGB: 7.5, swapGB: 0, loadSeconds: 12, readTps: 200, writeTps: 20.25, fit: "fits", stopped: null },
    { model: "b", ctx: 1048576, engineGB: 40, fit: "no", stopped: "too big" },
  ], "M1, 32 GB");
  assert.match(table, /^M1, 32 GB\n/);
  assert.match(table, /\| a \| 128K \| 8\.0 GB \| 7\.5 GB \| 0\.0 GB \| 12\.0 s \| 200\.0 tok\/s \| 20\.3 tok\/s \| fits \|/);
  assert.match(table, /\| b \| 1M \| 40\.0 GB \| – \| – \| – \| – \| – \| no: too big \|/);
});
