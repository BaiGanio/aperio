import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { checkNoToolUse, createTurnEvidence } from "../../../lib/agent/turn-diagnostics.js";

const provider = { name: "test", model: "test-model" };

function makeEvidence() {
  return createTurnEvidence().forTurn([], provider);
}

function makeEmitter() {
  const sent = [];
  return { sent, send: msg => sent.push(msg) };
}

describe("checkNoToolUse", () => {
  test("never warns when no mutation tool was offered, even after repeated prose-with-code turns", () => {
    const evidence = makeEvidence();
    const emitter = makeEmitter();
    for (let i = 0; i < 5; i++) {
      checkNoToolUse({
        evidence, provider, emitter,
        finalText: "Here's an LRU cache:\n```js\nclass LRU {}\n```",
        toolCallCount: 0,
        hadMutationToolOffered: false,
      });
    }
    assert.equal(emitter.sent.length, 0);
    assert.equal(evidence.toolWarningEmitted, false);
  });

  test("warns after two consecutive prose-with-code turns when a mutation tool WAS offered and unused", () => {
    const evidence = makeEvidence();
    const emitter = makeEmitter();
    const turn = () => checkNoToolUse({
      evidence, provider, emitter,
      finalText: "```js\nconsole.log('hi');\n```",
      toolCallCount: 0,
      hadMutationToolOffered: true,
    });
    turn();
    assert.equal(emitter.sent.length, 0, "single turn is not evidence");
    turn();
    assert.equal(emitter.sent.length, 1);
    assert.deepEqual(emitter.sent[0], { type: "no_tool_use_detected", model: "test-model" });
  });

  test("only warns once even if the streak keeps going", () => {
    const evidence = makeEvidence();
    const emitter = makeEmitter();
    for (let i = 0; i < 4; i++) {
      checkNoToolUse({
        evidence, provider, emitter,
        finalText: "```js\nfoo();\n```",
        toolCallCount: 0,
        hadMutationToolOffered: true,
      });
    }
    assert.equal(emitter.sent.length, 1);
  });

  test("an actual tool call resets the streak", () => {
    const evidence = makeEvidence();
    const emitter = makeEmitter();
    checkNoToolUse({
      evidence, provider, emitter,
      finalText: "```js\nfoo();\n```",
      toolCallCount: 0,
      hadMutationToolOffered: true,
    });
    checkNoToolUse({
      evidence, provider, emitter,
      finalText: "wrote it",
      toolCallCount: 1,
      hadMutationToolOffered: true,
    });
    checkNoToolUse({
      evidence, provider, emitter,
      finalText: "```js\nbar();\n```",
      toolCallCount: 0,
      hadMutationToolOffered: true,
    });
    assert.equal(emitter.sent.length, 0, "streak should have reset after the tool call");
  });

  test("a turn without the mutation tool offered is neutral and does not break an existing streak", () => {
    const evidence = makeEvidence();
    const emitter = makeEmitter();
    checkNoToolUse({
      evidence, provider, emitter,
      finalText: "```js\nfoo();\n```",
      toolCallCount: 0,
      hadMutationToolOffered: true,
    });
    checkNoToolUse({
      evidence, provider, emitter,
      finalText: "```js\nunrelated();\n```",
      toolCallCount: 0,
      hadMutationToolOffered: false,
    });
    checkNoToolUse({
      evidence, provider, emitter,
      finalText: "```js\nbar();\n```",
      toolCallCount: 0,
      hadMutationToolOffered: true,
    });
    assert.equal(emitter.sent.length, 1, "the two real offered-and-ignored turns should still count as the streak");
  });

  test("noTools bypasses the check entirely", () => {
    const evidence = makeEvidence();
    const emitter = makeEmitter();
    for (let i = 0; i < 3; i++) {
      checkNoToolUse({
        evidence, provider, emitter,
        finalText: "```js\nfoo();\n```",
        toolCallCount: 0,
        hadMutationToolOffered: true,
        noTools: true,
      });
    }
    assert.equal(emitter.sent.length, 0);
  });

  test("answer artifacts count as evidence of tool-equivalent output and reset the streak", () => {
    const evidence = makeEvidence();
    const emitter = makeEmitter();
    checkNoToolUse({
      evidence, provider, emitter,
      finalText: "```js\nfoo();\n```",
      toolCallCount: 0,
      hadMutationToolOffered: true,
    });
    checkNoToolUse({
      evidence, provider, emitter,
      finalText: "built it",
      toolCallCount: 0,
      answerArtifactCount: 1,
      hadMutationToolOffered: true,
    });
    checkNoToolUse({
      evidence, provider, emitter,
      finalText: "```js\nbar();\n```",
      toolCallCount: 0,
      hadMutationToolOffered: true,
    });
    assert.equal(emitter.sent.length, 0, "streak should have reset after the artifact turn");
  });
});

describe("createTurnEvidence (F-R4-A05-4)", () => {
  const user = (content) => ({ role: "user", content });

  test("keeps the evidence of one chat and one model between turns", () => {
    const evidence = createTurnEvidence();
    const messages = [user("a")];
    const first = evidence.forTurn(messages, provider);
    messages.push(user("b"));
    assert.equal(evidence.forTurn(messages, { ...provider }), first);
  });

  test("starts again for another chat, another model, and other messages in the same list", () => {
    const evidence = createTurnEvidence();
    const messages = [user("a")];
    const first = evidence.forTurn(messages, provider);
    assert.notEqual(evidence.forTurn([user("a")], provider), first);

    const switched = evidence.forTurn(messages, { ...provider, model: "other" });
    assert.notEqual(switched, first);
    messages.splice(0, 1, user("resumed"), user("next"));
    assert.notEqual(evidence.forTurn(messages, { ...provider, model: "other" }), switched);
  });
});
