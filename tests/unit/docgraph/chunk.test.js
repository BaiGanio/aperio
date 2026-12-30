import "#require-box";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chunkText } from "../../../lib/docgraph/chunk.js";

const KEYS = ["DOCGRAPH_CHUNK_TOKENS", "DOCGRAPH_CHUNK_OVERLAP"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

describe("chunkText reads its sizes at call time", () => {
  test("uses the default size when the env is unset", () => {
    for (const k of KEYS) delete process.env[k];
    const text = "a".repeat(512 * 4);
    assert.equal(chunkText(text).length, 1);
  });

  test("a chunk size set after import changes the split", () => {
    process.env.DOCGRAPH_CHUNK_TOKENS = "10";
    process.env.DOCGRAPH_CHUNK_OVERLAP = "0";
    const chunks = chunkText(words(200));
    assert.ok(chunks.length > 10);
    for (const c of chunks) assert.ok(c.text.length <= 40);
  });

  test("an overlap set after import repeats text between chunks", () => {
    process.env.DOCGRAPH_CHUNK_TOKENS = "20";
    process.env.DOCGRAPH_CHUNK_OVERLAP = "5";
    const [first, second] = chunkText(words(200));
    const tail = first.text.split(" ").pop();
    assert.ok(second.text.includes(tail));
  });
});

describe("chunkText keeps the number of chunks small (F-R4-A19-2)", () => {
  const text = words(9000);
  const split = (size, overlap) => {
    process.env.DOCGRAPH_CHUNK_TOKENS = size;
    process.env.DOCGRAPH_CHUNK_OVERLAP = overlap;
    return chunkText(text);
  };

  for (const [size, overlap] of [["512", "512"], ["64", "64"], ["64", "9999"], ["64", "16"]]) test(`${size} tokens with an overlap of ${overlap}`, () => {
    const chunks = split(size, overlap);
    assert.ok(chunks.length <= Math.ceil(text.length / Number(size)) + 1, `${chunks.length} chunks`);
    assert.ok(chunks.at(-1).text.endsWith("w8999"));
  });

  for (const [size, overlap] of [["0", "64"], ["-5", "64"], ["abc", "abc"], ["512", "-3"]]) test(`a size of ${size} with an overlap of ${overlap} still gives chunks`, () => {
    const chunks = split(size, overlap);
    assert.ok(chunks.length > 10 && chunks.length < 60, `${chunks.length} chunks`);
  });
});
