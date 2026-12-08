import test from "node:test";
import assert from "node:assert/strict";
import { createLifecycleRunner } from "../../../lib/agent/middleware.js";
import {
  MODEL_CONTEXT_MIDDLEWARE_NAMES,
  TOOL_RESULT_OFFLOAD_MIDDLEWARE_NAME,
  appendTailToMessages,
  createModelContextMiddleware,
  createToolResultOffloadMiddleware,
  projectObservedInputTokens,
} from "../../../lib/agent/model-context-middleware.js";

const noop = () => {};
const logger = { info: noop, warn: noop };

test("projects newly appended recall results into the next request's input pressure", () => {
  assert.equal(projectObservedInputTokens({
    observedInputTokens: 9_775,
    previousMessageTokens: 120,
    currentMessageTokens: 1_820,
  }), 11_475);
});

test("composes the context stage, memory pointers, skills, and tool profiles in named order; the history is not cut here", async () => {
  const events = [];
  const calls = [];
  const messages = [
    { role: "user", content: "oldest" },
    { role: "assistant", content: "older" },
    { role: "user", content: "previous" },
    { role: "assistant", content: "recent" },
    { role: "user", content: "current request" },
  ];
  const turn = { skills: [{ name: "docs" }] };
  const tools = [{ name: "read_file", inputSchema: { type: "object" } }];
  const middleware = createModelContextMiddleware({
    emitter: { send: event => events.push(event) },
    getMemoryPointers: () => ["MEMORY POINTER"],
    ensureTurn(receivedMessages, userText) {
      calls.push(["ensureTurn", receivedMessages.length, userText]);
      return turn;
    },
    logTurnOnce(receivedTurn) {
      calls.push(["logTurnOnce", receivedTurn]);
    },
    getSkillPrompts(receivedTurn) {
      calls.push(["getSkillPrompts", receivedTurn]);
      return ["SKILL PROMPT"];
    },
    getSelectedTools(receivedTurn) {
      calls.push(["getSelectedTools", receivedTurn]);
      return tools;
    },
  });
  const runner = createLifecycleRunner(middleware);

  assert.deepEqual(runner.middlewareNames, MODEL_CONTEXT_MIDDLEWARE_NAMES);
  const prepared = await runner.run("beforeModel", {
    messages,
    observedInputTokens: 0,
    contextWindow: 100_000,
    providerLabel: "test",
    promptParts: ["BASE"],
    tailAppend: [],
  });
  const selected = await runner.run("selectTools", {
    messages: prepared.request.messages,
    userText: prepared.request.userText,
    turn: prepared.request.turn,
    tools: [],
  });

  assert.deepEqual(prepared.request.messages, messages);
  assert.equal(prepared.request.userText, "current request");
  assert.deepEqual(prepared.request.promptParts, ["BASE", "MEMORY POINTER", "SKILL PROMPT"]);
  assert.deepEqual(prepared.request.skillPromptParts, ["SKILL PROMPT"]);
  assert.deepEqual(prepared.request.tailAppend, []);
  assert.deepEqual(selected.request.tools, tools);
  assert.deepEqual(calls, [
    ["ensureTurn", 5, "current request"],
    ["logTurnOnce", turn],
    ["getSkillPrompts", turn],
    ["logTurnOnce", turn],
    ["getSelectedTools", turn],
  ]);
  assert.deepEqual(events, []);
  assert.deepEqual(messages[1], { role: "assistant", content: "older" });
});

// P1 review finding (llamacpp-multiturn-latency.md Step 2, round 9):
// ensureTurn's tool/skill selection was always fed the context-trimming
// stage's own OUTPUT (request.messages, already trimmed by the time the
// skill-injection/tool-profile-selection stages run) — turn-planner.js's
// sticky pin/carry fold reconstructs purely by re-scanning whatever
// `messages` it receives for historical tool-using turns, so a trimmed-away
// turn was indistinguishable from "no tool used in a while," silently
// resetting the pin (or, via countUserTurns, undercounting turnNum) with no
// TOOL_PIN_TURNS gap ever having occurred. Fixed by threading the caller's
// real, untrimmed conversation through as `untrimmedMessages`.
test("ensureTurn's tool/skill selection uses untrimmedMessages when given, not the trimmed tail", async () => {
  const calls = [];
  const trimmedAwayMessages = [
    { role: "user", content: "oldest" },
    { role: "assistant", content: "older" },
    { role: "user", content: "previous" },
    { role: "assistant", content: "recent" },
    { role: "user", content: "current request" },
  ];
  const untrimmedMessages = [
    { role: "user", content: "way back at the start of this long conversation" },
    ...trimmedAwayMessages,
  ];
  const turn = { skills: [] };
  const middleware = createModelContextMiddleware({
    emitter: { send: noop },
    logger,
    maxHistory: 3,
    getMemoryPointers: () => [],
    ensureTurn(receivedMessages, userText) {
      calls.push(["ensureTurn", receivedMessages, userText]);
      return turn;
    },
    logTurnOnce: noop,
    getSkillPrompts: () => [],
    getSelectedTools: () => [],
    untrimmedMessages,
  });
  const runner = createLifecycleRunner(middleware);

  await runner.run("beforeModel", {
    messages: trimmedAwayMessages,
    observedInputTokens: 0,
    contextWindow: 100_000,
    providerLabel: "test",
    promptParts: [],
    tailAppend: [],
  });

  assert.deepEqual(calls, [["ensureTurn", untrimmedMessages, "current request"]]);
});

test("falls back to request.messages (the trimmed tail) when untrimmedMessages is omitted", async () => {
  // Every existing caller that doesn't pass untrimmedMessages must keep
  // getting exactly today's behavior — no silent change for callers that
  // haven't opted in.
  const calls = [];
  const messages = [
    { role: "user", content: "oldest" },
    { role: "assistant", content: "older" },
    { role: "user", content: "current request" },
  ];
  const turn = { skills: [] };
  const middleware = createModelContextMiddleware({
    emitter: { send: noop },
    logger,
    getMemoryPointers: () => [],
    ensureTurn(receivedMessages, userText) {
      calls.push(["ensureTurn", receivedMessages, userText]);
      return turn;
    },
    logTurnOnce: noop,
    getSkillPrompts: () => [],
    getSelectedTools: () => [],
  });
  const runner = createLifecycleRunner(middleware);

  const prepared = await runner.run("beforeModel", {
    messages,
    observedInputTokens: 0,
    contextWindow: 100_000,
    providerLabel: "test",
    promptParts: [],
    tailAppend: [],
  });

  assert.deepEqual(calls, [["ensureTurn", prepared.request.messages, "current request"]]);
});

// P2 review finding: ensureTurn's `messages` arg is intentionally the FULL
// untrimmed history (so the sticky pin/carry fold can see historical
// tool-using turns the context-trimmer already shed — see the test above),
// but planTurnTools' hasInlineImage/standaloneVision must NOT be derived from
// that same untrimmed array — an image old enough to have fallen out of the
// trimmed, model-facing context is no longer visible to the model, so it must
// not still classify an unrelated later turn as standalone vision. Both
// call sites in this middleware must pass the TRIMMED request.messages as
// ensureTurn's third (imageMessages) argument, distinct from the untrimmed
// first argument.
test("threads the trimmed request.messages as ensureTurn's imageMessages argument, separate from the untrimmed messages argument", async () => {
  const calls = [];
  const trimmedTail = [
    { role: "user", content: "previous" },
    { role: "assistant", content: "recent" },
    { role: "user", content: "current request" },
  ];
  const untrimmedMessages = [
    { role: "user", content: [
      { type: "text", text: "describe this image" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
    ] },
    ...trimmedTail,
  ];
  const turn = { skills: [] };
  const middleware = createModelContextMiddleware({
    emitter: { send: noop },
    logger,
    maxHistory: 20,
    getMemoryPointers: () => [],
    ensureTurn(receivedMessages, userText, imageMessages) {
      calls.push(["ensureTurn", receivedMessages, userText, imageMessages]);
      return turn;
    },
    logTurnOnce: noop,
    getSkillPrompts: () => [],
    getSelectedTools: () => [],
    untrimmedMessages,
  });
  const runner = createLifecycleRunner(middleware);

  const prepared = await runner.run("beforeModel", {
    messages: trimmedTail,
    observedInputTokens: 0,
    contextWindow: 100_000,
    providerLabel: "test",
    promptParts: [],
    tailAppend: [],
  });

  assert.deepEqual(calls, [["ensureTurn", untrimmedMessages, "current request", prepared.request.messages]]);
  assert.notDeepEqual(prepared.request.messages, untrimmedMessages, "imageMessages must be the trimmed tail, not the untrimmed history the stale image lives in");
});

test("the context stage sends the pressure signals once and never cuts or changes the history", async () => {
  const events = [];
  const messages = Array.from({ length: 12 }, (_, index) => ({
    role: index % 2 ? "assistant" : "user",
    content: "x".repeat(2_000),
  }));
  const original = structuredClone(messages);
  const runner = createLifecycleRunner(createModelContextMiddleware({
    emitter: { send: event => events.push(event) },
    getMemoryPointers: () => [],
    ensureTurn: () => ({ skills: [] }),
    logTurnOnce: noop,
    getSkillPrompts: () => [],
    getSelectedTools: () => [],
  }));
  const request = { messages, observedInputTokens: 20_000, contextWindow: 4_000, providerLabel: "llamacpp", promptParts: [] };

  const first = await runner.run("beforeModel", request);
  await runner.run("beforeModel", request);

  assert.equal(first.request.messages.length, 12);
  assert.equal(first.request.pct, 500);
  assert.deepEqual(events.map(event => event.type), ["context_warning", "context_handoff_suggested", "context_summarize_suggested"]);
  assert.deepEqual(messages, original);
});

test("tool-result offloading is an afterTool middleware and fails open", async () => {
  const ids = new Set();
  const events = [];
  const warnings = [];
  const context = { scope: "session", ownerId: "session-1", contextWindow: 8_000 };
  const runner = createLifecycleRunner([
    createToolResultOffloadMiddleware({
      offloadToolResult: (result, owner) => ({
        result: "preview",
        artifacts: [{
          id: "artifact-1",
          scope: owner.scope,
          byteCount: result.length,
          originalTokenCount: 10,
        }],
      }),
      artifactContext: context,
      artifactIds: ids,
      emitter: { send: event => events.push(event) },
      logger: { info: noop, warn: message => warnings.push(message) },
    }),
  ]);

  assert.deepEqual(runner.middlewareNames, [TOOL_RESULT_OFFLOAD_MIDDLEWARE_NAME]);
  const result = await runner.run("afterTool", { name: "read_file", result: "complete" });
  assert.equal(result.request.result, "preview");
  assert.deepEqual([...ids], ["artifact-1"]);
  assert.deepEqual(events, [{
    type: "tool_result_offloaded",
    name: "read_file",
    artifactId: "artifact-1",
    scope: "session",
    byteCount: 8,
    tokenCount: 10,
  }]);
  assert.deepEqual(warnings, []);

  const failing = createLifecycleRunner([
    createToolResultOffloadMiddleware({
      offloadToolResult: () => { throw new Error("disk full"); },
      artifactContext: context,
      artifactIds: new Set(),
      emitter: { send: noop },
      logger: { info: noop, warn: message => warnings.push(message) },
    }),
  ]);
  const unchanged = await failing.run("afterTool", { name: "read_file", result: "complete" });
  assert.equal(unchanged.request.result, "complete");
  assert.match(warnings[0], /disk full/);
});

test("offloading a result clears the docgraph session dedup cache (round 14, P1)", async () => {
  // Regression: docgraphHandlers.js's doc_batch commits the session dedup
  // cache (sessionReadFacts) inside the MCP child process the instant the
  // tool call returns — before this middleware ever runs. When the result is
  // large enough to be offloaded here, the model only receives the preview
  // (finalizeToolResult returns THIS middleware's `result`), yet the dedup
  // cache already claims the full document was "already read". Without
  // invalidating it here, a later doc_batch for the same document (once
  // read_artifact's turn-scoped exposure has expired) would return only the
  // dedup pointer, permanently withholding content the model never saw.
  const cleared = [];
  const runner = createLifecycleRunner([
    createToolResultOffloadMiddleware({
      offloadToolResult: () => ({
        result: "preview",
        artifacts: [{ id: "artifact-1", scope: "session", byteCount: 200_000, originalTokenCount: 50_000 }],
      }),
      artifactContext: { scope: "session", ownerId: "session-1", contextWindow: 8_000 },
      artifactIds: new Set(),
      emitter: { send: noop },
      logger,
      clearDocSessionCache: async (sessionId) => { cleared.push(sessionId); },
      docSessionId: "conn-dedup-1",
    }),
  ]);

  await runner.run("afterTool", { name: "docgraph_doc_batch", result: "a huge doc_batch payload" });
  assert.deepEqual(cleared, ["conn-dedup-1"], "the connection's doc_batch dedup cache must be invalidated when its result is offloaded");
});

test("a tool result that is NOT offloaded never clears the dedup cache", async () => {
  const cleared = [];
  const runner = createLifecycleRunner([
    createToolResultOffloadMiddleware({
      offloadToolResult: (result) => ({ result, artifacts: [] }), // under the size threshold — no offload
      artifactContext: { scope: "session", ownerId: "session-1", contextWindow: 8_000 },
      artifactIds: new Set(),
      emitter: { send: noop },
      logger,
      clearDocSessionCache: async (sessionId) => { cleared.push(sessionId); },
      docSessionId: "conn-dedup-1",
    }),
  ]);

  await runner.run("afterTool", { name: "docgraph_doc_batch", result: "small result" });
  assert.deepEqual(cleared, [], "no offload happened, so the dedup cache must be left alone");
});

test("no docSessionId or no clearDocSessionCache callback never throws and never clears", async () => {
  const runner = createLifecycleRunner([
    createToolResultOffloadMiddleware({
      offloadToolResult: () => ({
        result: "preview",
        artifacts: [{ id: "artifact-1", scope: "session", byteCount: 200_000, originalTokenCount: 50_000 }],
      }),
      artifactContext: { scope: "session", ownerId: "session-1", contextWindow: 8_000 },
      artifactIds: new Set(),
      emitter: { send: noop },
      logger,
      // clearDocSessionCache/docSessionId both omitted — e.g. a non-WebSocket caller (CLI/harness).
    }),
  ]);

  const result = await runner.run("afterTool", { name: "docgraph_doc_batch", result: "a huge doc_batch payload" });
  assert.equal(result.request.result, "preview");
});

test("a throwing clearDocSessionCache fails open — the offload result still returns", async () => {
  const warnings = [];
  const runner = createLifecycleRunner([
    createToolResultOffloadMiddleware({
      offloadToolResult: () => ({
        result: "preview",
        artifacts: [{ id: "artifact-1", scope: "session", byteCount: 200_000, originalTokenCount: 50_000 }],
      }),
      artifactContext: { scope: "session", ownerId: "session-1", contextWindow: 8_000 },
      artifactIds: new Set(),
      emitter: { send: noop },
      logger: { info: noop, warn: message => warnings.push(message) },
      clearDocSessionCache: async () => { throw new Error("mcp round trip failed"); },
      docSessionId: "conn-dedup-1",
    }),
  ]);

  const result = await runner.run("afterTool", { name: "docgraph_doc_batch", result: "a huge doc_batch payload" });
  assert.equal(result.request.result, "preview", "the offload itself must still succeed even if the cache clear failed");
  assert.match(warnings[0], /mcp round trip failed/);
});

// ── WS-A: shared tail-attachment plumbing ─────────────────────────────────
// isFirstHop detection (context-trimming stage) + appendTailToMessages, the
// generic clone-and-splice mechanism that WS-B (clock) and WS-C (skills) will
// push onto instead of promptParts.

function stubMiddleware(overrides = {}) {
  return createModelContextMiddleware({
    emitter: { send: noop },
    logger,
    getMemoryPointers: () => [],
    ensureTurn: () => ({ skills: [] }),
    logTurnOnce: noop,
    getSkillPrompts: () => [],
    getSelectedTools: () => [],
    ...overrides,
  });
}

function runBeforeModel(middleware, request) {
  return createLifecycleRunner(middleware).run("beforeModel", {
    observedInputTokens: 0,
    contextWindow: 100_000,
    providerLabel: "test",
    promptParts: [],
    tailAppend: [],
    ...request,
  });
}

test("A1: isFirstHop is true when the newest message is the user's own turn", async () => {
  const messages = [
    { role: "user", content: "oldest" },
    { role: "assistant", content: "reply" },
    { role: "user", content: "current request" },
  ];
  const prepared = await runBeforeModel(stubMiddleware(), { messages });
  assert.equal(prepared.request.isFirstHop, true);
});

test("A2: isFirstHop is false on every hop after the first within a turn", async () => {
  const twoHop = [
    { role: "user", content: "current request" },
    { role: "assistant", content: [{ type: "tool_use", id: "1", name: "read_file", input: {} }] },
    { role: "tool", tool_call_id: "1", content: "file contents" },
  ];
  const prepared2 = await runBeforeModel(stubMiddleware(), { messages: twoHop });
  assert.equal(prepared2.request.isFirstHop, false);

  const threeHop = [
    { role: "user", content: "current request" },
    { role: "assistant", content: [{ type: "tool_use", id: "1", name: "read_file", input: {} }] },
    { role: "tool", tool_call_id: "1", content: "first result" },
    { role: "assistant", content: [{ type: "tool_use", id: "2", name: "read_file", input: {} }] },
    { role: "tool", tool_call_id: "2", content: "second result" },
  ];
  const prepared3 = await runBeforeModel(stubMiddleware(), { messages: threeHop });
  assert.equal(prepared3.request.isFirstHop, false);
});

test("A3: appendTailToMessages splices into a clone, not the original message (string content)", async () => {
  const originalMessages = [
    { role: "user", content: "current request" },
  ];
  const markerStage = {
    name: "test-marker",
    beforeModel(request) {
      if (!request.isFirstHop) return undefined;
      return { update: { tailAppend: [...request.tailAppend, "MARKER"] } };
    },
  };
  const prepared = await runBeforeModel([...stubMiddleware(), markerStage], { messages: originalMessages });
  const finalMessages = appendTailToMessages(prepared.request.messages, prepared.request.tailAppend);

  assert.notEqual(finalMessages.at(-1), originalMessages.at(-1));
  assert.doesNotMatch(originalMessages.at(-1).content, /MARKER/);
  assert.match(finalMessages.at(-1).content, /current request/);
  assert.match(finalMessages.at(-1).content, /MARKER/);
});

test("A3 edge case: multimodal content clones and appends without dropping image blocks", () => {
  const original = [{
    role: "user",
    content: [
      { type: "text", text: "describe this" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "abc123" } },
    ],
  }];
  const result = appendTailToMessages(original, ["MARKER"]);

  assert.notEqual(result.at(-1), original.at(-1));
  // Original untouched.
  assert.equal(original.at(-1).content.length, 2);
  assert.doesNotMatch(original.at(-1).content[0].text, /MARKER/);

  const blocks = result.at(-1).content;
  assert.equal(blocks.length, 2);
  assert.equal(blocks[1].type, "image");
  assert.deepEqual(blocks[1], original.at(-1).content[1]);
  assert.equal(blocks[0].type, "text");
  assert.match(blocks[0].text, /describe this/);
  assert.match(blocks[0].text, /MARKER/);
});

test("A4: no tailAppend contributors is a no-op", async () => {
  const messages = [
    { role: "user", content: "current request" },
  ];
  const prepared = await runBeforeModel(stubMiddleware(), { messages });
  assert.deepEqual(prepared.request.tailAppend, []);
  const finalMessages = appendTailToMessages(prepared.request.messages, prepared.request.tailAppend);
  assert.equal(finalMessages, prepared.request.messages);
});

// ── WS-C: skill placement ─────────────────────────────────────────────────
// getSkillPrompts' contribution lands in promptParts (the cached system
// prompt), NOT in tailAppend. It used to ride tailAppend on the reasoning
// that the newest message is never a cache hit anyway — true within a turn,
// false across turns, because turn N's newest message is turn N+1's cached
// prefix. The 2026-08-13 T-G2.3 round-6 msgprint diagnostic measured the
// block relocating (index 1: 23,411B → 199B) on every boundary, capping
// llama.cpp KV reuse at system+tools and forcing a 250-300s reprocess.

test("C1: skill-injection stage contributes to promptParts, not tailAppend", async () => {
  const middleware = stubMiddleware({ getSkillPrompts: () => ["XLSX SKILL GUIDANCE"] });
  const prepared = await runBeforeModel(middleware, {
    messages: [{ role: "user", content: "please help me export this xlsx" }],
    promptParts: ["BASE"],
  });
  assert.deepEqual(prepared.request.promptParts, ["BASE", "XLSX SKILL GUIDANCE"]);
  assert.deepEqual(prepared.request.skillPromptParts, ["XLSX SKILL GUIDANCE"]);
  assert.deepEqual(prepared.request.tailAppend, []);
});

test("C1: the skill block stays in the system prompt on every hop and never enters the message array", async () => {
  const middleware = stubMiddleware({ getSkillPrompts: () => ["XLSX SKILL GUIDANCE"] });

  // Hop 1 — first request of the turn.
  const prepared1 = await runBeforeModel(middleware, {
    messages: [{ role: "user", content: "please help me export this xlsx" }],
    promptParts: ["BASE"],
  });
  assert.equal(prepared1.request.isFirstHop, true);
  assert.deepEqual(prepared1.request.promptParts, ["BASE", "XLSX SKILL GUIDANCE"]);

  // Hop 2 — same turn continues with a tool call/result appended. The skill
  // block must be byte-identical in the system prompt and must not have been
  // spliced into any message: a splice is what moved across turn boundaries.
  const prepared2 = await runBeforeModel(middleware, {
    messages: [
      { role: "user", content: "please help me export this xlsx" },
      { role: "assistant", content: [{ type: "tool_use", id: "1", name: "read_file", input: {} }] },
      { role: "tool", tool_call_id: "1", content: "file contents" },
    ],
    promptParts: ["BASE"],
  });
  assert.equal(prepared2.request.isFirstHop, false);
  assert.deepEqual(prepared2.request.promptParts, ["BASE", "XLSX SKILL GUIDANCE"]);

  const final = appendTailToMessages(
    prepared2.request.messages, prepared2.request.tailAppend, prepared2.request.lastUser,
  );
  // No message carries skill content — the array is untouched by skills.
  assert.equal(final[0].content, "please help me export this xlsx");
  assert.equal(final.at(-1).content, "file contents");
});

test("C2: an unrelated follow-up turn carries no skill block (anti-bleed)", async () => {
  let call = 0;
  const middleware = stubMiddleware({
    getSkillPrompts: () => (++call === 1 ? ["DEBUG SKILL GUIDANCE"] : []),
  });

  const turn1 = await runBeforeModel(middleware, {
    messages: [{ role: "user", content: "why is this stack trace happening" }],
    promptParts: ["BASE"],
  });
  assert.deepEqual(turn1.request.promptParts, ["BASE", "DEBUG SKILL GUIDANCE"]);

  const turn2 = await runBeforeModel(middleware, {
    messages: [{ role: "user", content: "hey, how are you?" }],
    promptParts: ["BASE"],
  });
  assert.deepEqual(turn2.request.promptParts, ["BASE"]);
  assert.deepEqual(turn2.request.skillPromptParts, []);
});

test("C4: multimodal first message — skills stay in the system prompt, message blocks untouched", async () => {
  const userMsg = {
    role: "user",
    content: [
      { type: "text", text: "describe and log this" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "abc123" } },
    ],
  };
  const middleware = stubMiddleware({ getSkillPrompts: () => ["IMAGE SKILL GUIDANCE"] });
  const prepared = await runBeforeModel(middleware, {
    messages: [userMsg],
    promptParts: ["BASE"],
  });
  const final = appendTailToMessages(
    prepared.request.messages, prepared.request.tailAppend, prepared.request.lastUser,
  );

  assert.deepEqual(prepared.request.promptParts, ["BASE", "IMAGE SKILL GUIDANCE"]);
  const blocks = final.at(-1).content;
  assert.equal(blocks.length, 2);
  assert.equal(blocks[1].type, "image");
  assert.deepEqual(blocks[1], userMsg.content[1]);
  assert.equal(blocks[0].text, "describe and log this");
  // Original untouched.
  assert.doesNotMatch(userMsg.content[0].text, /IMAGE SKILL GUIDANCE/);
});
