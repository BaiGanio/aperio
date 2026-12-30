import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { makeCliEmitter } from "../../../lib/emitters/cliEmitter.js";

function renderAnswer(answer) {
  let buf = "";
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = (s) => { buf += s; return true; };
  try {
    const e = makeCliEmitter(() => {});
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: answer });
    e.send({ type: "stream_end", usage: {} });
  } finally {
    process.stdout.write = orig;
  }
  return buf;
}

const GREEN = "\x1b[32m"; // hljs keyword
const BLUE  = "\x1b[34m"; // hljs title
const CYAN  = "\x1b[36m";

describe("cliEmitter code-block highlighting", () => {
  test("highlights a fenced block in a supported language", () => {
    const out = renderAnswer("```js\nconst x = 1; // hi\n```");
    // keyword + comment get hljs colors, not flat cyan
    assert.ok(out.includes(GREEN), "expected green keyword span");
    assert.ok(out.includes("┌─"), "expected code-block border");
    assert.ok(out.includes("│"), "expected gutter");
  });

  test("resolves hljs aliases (js, py, sh, html)", () => {
    for (const lang of ["js", "py", "sh", "html"]) {
      const out = renderAnswer(`\`\`\`${lang}\nx\n\`\`\``);
      assert.ok(out.includes("┌─"), `border for ${lang}`);
    }
  });

  test("falls back to flat cyan for unsupported languages", () => {
    const out = renderAnswer("```rust\nlet y = 2;\n```");
    assert.ok(out.includes(`${CYAN}let y = 2;`), "expected flat cyan line");
    assert.ok(!out.includes(BLUE), "no hljs title color in fallback");
  });

  test("falls back to flat cyan when no language is given", () => {
    const out = renderAnswer("```\nplain text\n```");
    assert.ok(out.includes(`${CYAN}plain text`), "expected flat cyan line");
  });

  test("preserves line count inside the gutter", () => {
    const out = renderAnswer("```python\ndef f(x):\n    return x + 1\n# end\n```");
    const gutterLines = out.split("\n").filter(l => l.includes("│"));
    assert.equal(gutterLines.length, 3, "three code lines wrapped in the gutter");
  });
});

function capture(options = {}) {
  const chunks = [];
  const e = makeCliEmitter(() => {}, {}, { live: false, ...options, out: (s) => chunks.push(s) });
  return { e, text: () => chunks.join(""), chunks };
}

describe("cliEmitter streaming", () => {
  test("streams word by word whenever stdout is a terminal, even with a custom writer", () => {
    const wasTTY = process.stdout.isTTY;
    process.stdout.isTTY = true;
    try {
      const chunks = [];
      const e = makeCliEmitter(() => {}, {}, { out: (s) => chunks.push(s), columns: 80 });
      e.send({ type: "stream_start" });
      e.send({ type: "token", text: "Hel" });
      assert.equal(chunks.at(-1), "Hel", "first word piece shown at once");
      e.send({ type: "token", text: "lo" });
      assert.equal(chunks.at(-1), "lo", "next piece appended at once");
      e.send({ type: "stream_end", usage: {} });
    } finally {
      process.stdout.isTTY = wasTTY;
    }
  });

  test("prints each finished line before the turn ends", () => {
    const { e, text } = capture();
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: "Hello **wor" });
    assert.ok(!text().includes("Hello"), "an unfinished line waits for its newline");
    e.send({ type: "token", text: "ld**\nSecond" });
    assert.ok(text().includes("Aperio"), "label printed with the first text");
    assert.ok(text().includes("Hello \x1b[1mworld"), "finished line printed with formatting");
    assert.ok(!text().includes("Second"), "the open line is not printed yet");
    e.send({ type: "stream_end", usage: {} });
    assert.ok(text().includes("Second"), "the last line is printed at the end");
  });

  test("shows the open line as it grows in a live terminal, then redraws it formatted", () => {
    const { e, text, chunks } = capture({ live: true, columns: 80 });
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: "Hi **the" });
    assert.ok(text().endsWith("Hi **the"), "raw partial line shown at once");
    e.send({ type: "token", text: "re**\n" });
    assert.ok(chunks.includes("\r\x1b[J"), "partial line cleared before the formatted redraw");
    assert.ok(text().includes("Hi \x1b[1mthere"), "formatted line follows");
    e.send({ type: "stream_end", usage: {} });
  });

  test("drops trailing blank lines like the old trimEnd", () => {
    const { e, text } = capture();
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: "One\n\n\n" });
    e.send({ type: "stream_end", usage: {} });
    assert.ok(text().endsWith("One\n\n"), "one line, then the turn separator only");
  });

  test("keeps a blank line between paragraphs", () => {
    const { e, text } = capture();
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: "One\n\nTwo" });
    e.send({ type: "stream_end", usage: {} });
    assert.ok(text().includes("One\n\nTwo"), "paragraph gap kept");
  });

  test("whitespace-only tokens never print a label", () => {
    const { e, text } = capture();
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: "\n  \n" });
    e.send({ type: "stream_end", usage: {} });
    assert.ok(!text().includes("Aperio"), "no empty answer block");
  });

  test("a terminal that reports zero columns does not erase earlier lines", () => {
    const { e, chunks } = capture({ live: true, columns: 0 });
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: "short line" });
    e.send({ type: "token", text: "\n" });
    assert.ok(chunks.includes("\r\x1b[J"), "a one-row partial is cleared in place, no cursor-up");
    e.send({ type: "stream_end", usage: {} });
  });

  test("retract in a live terminal moves back over the streamed answer", () => {
    const { e, text } = capture({ live: true, columns: 80 });
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: "leaked line\npart" });
    e.send({ type: "retract" });
    assert.ok(text().includes("\r\x1b[3A\x1b[J"), "cursor moves up over label and line");
    e.send({ type: "token", text: "clean answer\n" });
    e.send({ type: "stream_end", usage: {} });
    assert.ok(text().includes("clean answer"), "the retried answer streams again");
  });

  test("a code block streams line by line and closes at the end", () => {
    const { e, text } = capture();
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: "```js\nconst a = 1;\n" });
    assert.ok(text().includes("┌─"), "fence opened");
    assert.ok(text().includes("│"), "first code line printed before the block ends");
    e.send({ type: "stream_end", usage: {} });
    assert.ok(text().includes("└─"), "unclosed fence closed at the end");
  });

  test("round-table answers keep the agent label", () => {
    const { e, text } = capture();
    e.send({ type: "roundtable_phase", phase: "review", agent_id: "verifier" });
    e.send({ type: "stream_start" });
    e.send({ type: "token", text: "looks right\n" });
    e.send({ type: "stream_end", agent_id: "verifier", usage: {} });
    assert.ok(text().includes("β:"), "verifier label shown");
  });
});
