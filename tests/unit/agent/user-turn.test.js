import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  RECALL_HEADER, TURN_CONTEXT,
  appendTurnContext, attachTurnContext, buildRecallBlock, recalledIdsIn, renderTurnContext, withTrailingNudge, withTurnContext,
} from "../../../lib/agent/user-turn.js";
import { estimateTokens } from "../../../lib/memory/tokenCount.js";

const row = (id, title, content = "Some content.") =>
  `[FACT] ${title} [similarity: 70.0%] (importance: 3)\n${content}\nTags: none\nID: ${id}`;
const recallText = (...rows) => rows.join("\n---\n");

describe("withTrailingNudge", () => {
  test("adds one trailing user message and leaves the system message alone", () => {
    const sent = [{ role: "system", content: "S" }, { role: "user", content: "hi" }];
    const out = withTrailingNudge(sent, ["first", "", null, "second"]);
    assert.deepEqual(out.at(-1), { role: "user", content: "first\n\nsecond" });
    assert.equal(out[0], sent[0]);
    assert.equal(sent.length, 2, "the input array is not changed");
  });

  test("no hints → the same array", () => {
    const sent = [{ role: "user", content: "hi" }];
    assert.equal(withTrailingNudge(sent, [null, ""]), sent);
  });
});

describe("turn context", () => {
  test("is attached once and rendered before the user's words", () => {
    const message = { role: "user", content: "find my invoices" };
    assert.equal(attachTurnContext(message, ["A", "", "B"], ["id-1"]), true);
    assert.equal(attachTurnContext(message, ["C"]), false, "a second attach never rewrites a sent turn");
    assert.equal(message.content, "find my invoices", "the stored words stay the user's own");
    assert.equal(withTurnContext(message).content, "A\n\nB\n\nfind my invoices");
    assert.equal(withTurnContext(message)[TURN_CONTEXT], undefined, "a rendered copy cannot be rendered twice");
    assert.deepEqual([...recalledIdsIn([message])], ["id-1"]);
  });

  test("an empty context attaches nothing", () => {
    const message = { role: "user", content: "hello" };
    assert.equal(attachTurnContext(message, ["", null]), false);
    assert.equal(withTurnContext(message), message);
  });

  test("content blocks get the context in their first text block, images stay", () => {
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "x" } };
    const message = { role: "user", content: [image, { type: "text", text: "what is this?" }] };
    attachTurnContext(message, ["CTX"]);
    const rendered = withTurnContext(message);
    assert.equal(rendered.content[0], image);
    assert.equal(rendered.content[1].text, "CTX\n\nwhat is this?");
    assert.equal(message.content[1].text, "what is this?");
  });

  test("appendTurnContext adds turn parts after an earlier context", () => {
    const message = { role: "user", content: "use the skill" };
    attachTurnContext(message, ["RECALL"]);
    assert.equal(appendTurnContext(message, ["SKILL", "", "SKILL"]), true);
    assert.equal(withTurnContext(message).content, "RECALL\n\nSKILL\n\nuse the skill");
    assert.equal(appendTurnContext(message, ["SKILL"]), false, "the same part is never added twice");
  });

  test("appendTurnContext skips parts an earlier kept message already carries", () => {
    const earlier = { role: "user", content: "one" };
    const later = { role: "user", content: "two" };
    appendTurnContext(earlier, ["SKILL"]);
    assert.equal(appendTurnContext(later, ["SKILL", "PLAN"], [earlier, later]), true);
    assert.equal(withTurnContext(later).content, "PLAN\n\ntwo");
  });

  test("appendTurnContext without fresh parts or a message does nothing", () => {
    assert.equal(appendTurnContext({ role: "user", content: "x" }, ["", null]), false);
    assert.equal(appendTurnContext(undefined, ["A"]), false);
  });

  test("renderTurnContext returns the same array when no message has context", () => {
    const messages = [{ role: "user", content: "hi" }];
    assert.equal(renderTurnContext(messages), messages);
  });
});

describe("buildRecallBlock", () => {
  const A = "aaaaaaaa-0000-4000-8000-00000000000a";
  const B = "aaaaaaaa-0000-4000-8000-00000000000b";

  test("frames the rows as a preview and returns their ids", () => {
    const out = buildRecallBlock(recallText(row(A, "Coffee"), row(B, "Pager")), { tokenBudget: 800 });
    assert.ok(out.block.startsWith(RECALL_HEADER));
    assert.match(out.block, /Coffee[\s\S]*Pager/);
    assert.deepEqual(out.ids, [A, B]);
  });

  test("rows already sent in this conversation are left out", () => {
    const out = buildRecallBlock(recallText(row(A, "Coffee"), row(B, "Pager")), { seenIds: new Set([A]), tokenBudget: 800 });
    assert.deepEqual(out.ids, [B]);
    assert.doesNotMatch(out.block, /Coffee/);
  });

  test("nothing new → null, so nothing is sent", () => {
    assert.equal(buildRecallBlock("No memories found.", { tokenBudget: 800 }), null);
    assert.equal(buildRecallBlock(recallText(row(A, "Coffee")), { seenIds: new Set([A]), tokenBudget: 800 }), null);
    assert.equal(buildRecallBlock("❌ recall failed", { tokenBudget: 800 }), null);
  });

  test("stays inside the token budget; a row that does not fit is left out", () => {
    const big = row(B, "Big", "x".repeat(3000));
    const out = buildRecallBlock(recallText(row(A, "Coffee"), big), { tokenBudget: 200 });
    assert.deepEqual(out.ids, [A]);
    assert.ok(estimateTokens(out.block) <= 200);
  });

  test("a first row bigger than the budget is clipped and marked", () => {
    const out = buildRecallBlock(recallText(row(A, "Big", "y".repeat(5000))), { tokenBudget: 100 });
    assert.deepEqual(out.ids, [A]);
    assert.ok(out.block.endsWith("…"));
    assert.ok(estimateTokens(out.block) <= 100);
  });

  test("maxRows caps the rows", () => {
    const out = buildRecallBlock(recallText(row(A, "Coffee"), row(B, "Pager")), { tokenBudget: 800, maxRows: 1 });
    assert.deepEqual(out.ids, [A]);
  });
});
