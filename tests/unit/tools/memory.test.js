// tests/tools/memory.test.js
// Tests for all memory tool handlers:
// rememberHandler, recallHandler, updateMemoryHandler,
// forgetHandler, backfillHandler, dedupHandler.
// Imports directly from mcp/tools/memory.js — no inline copies.

import "#require-box";
import { test, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { useEmbedder } from "../../helpers/useEmbedder.js";
import {
  rememberHandler,
  recallHandler,
  updateMemoryHandler,
  forgetHandler,
  backfillHandler,
  dedupHandler,
  takeRedactionMap,
} from "../../../lib/handlers/memory/memoryHandlers.js";
import { restore } from "../../../lib/privacy/redact.js";
import logger from "../../../lib/helpers/logger.js";
import { proposeMemoryHandler } from "../../../lib/handlers/memory/memoryHandlers.js";

const SECRET = "sk-proj-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c";
const KNOWN_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const MISSING_ID = "00000000-0000-4000-8000-000000000000";

function captureLogs(t) {
  const calls = [];
  for (const level of ["info", "warn", "error", "debug"]) {
    t.mock.method(logger, level, (...args) => { calls.push(args); });
  }
  return () => JSON.stringify(calls);
}

// ─── ctx / store factories ────────────────────────────────────────────────────

function makeMemory(overrides = {}) {
  return {
    id:         "aaaaaaaa-0000-0000-0000-000000000001",
    type:       "fact",
    title:      "Test title",
    content:    "Test content",
    tags:       ["testing"],
    importance: 3,
    tier:       1,
    source:     "claude",
    ...overrides,
  };
}

function makeStore(overrides = {}) {
  return {
    insert:               async (data) => ({ ...makeMemory(), ...data }),
    recall:               async () => [],
    getById:              async () => makeMemory(),
    update:               async (id, input) => ({ ...makeMemory(), ...input }),
    delete:               async () => "Test title",
    listWithoutEmbeddings: async () => [],
    setEmbedding:         async () => {},
    findDuplicates:       async () => [],
    mergeDuplicate:       async () => ({ changed: false }),
    ...overrides,
  };
}

function makeCtx(storeOverrides = {}, { vectorOn = true } = {}) {
  return {
    store:            makeStore(storeOverrides),
    generateEmbedding: async () => [0.1, 0.2, 0.3],
    vectorEnabled:    () => vectorOn,
  };
}

// ─── rememberHandler ─────────────────────────────────────────────────────────

describe("rememberHandler", () => {
  test("saves a memory and returns confirmation with id", async () => {
    const ctx = makeCtx();
    const result = await rememberHandler(ctx, {
      type: "fact", title: "Sky color", content: "The sky is blue.",
    });
    const text = result.content[0].text;
    assert.ok(text.includes("✅ Memory saved"));
    assert.ok(text.includes("[fact]"));
    assert.ok(text.includes("Sky color"));
  });

  test("includes semantic embedding note when embedding is generated", async () => {
    const ctx = makeCtx();
    const result = await rememberHandler(ctx, {
      type: "fact", title: "T", content: "C",
    });
    assert.ok(result.content[0].text.includes("with semantic embedding"));
  });

  test("omits embedding note when generateEmbedding returns null", async () => {
    const ctx = { ...makeCtx(), generateEmbedding: async () => null };
    const result = await rememberHandler(ctx, { type: "fact", title: "T", content: "C" });
    assert.ok(!result.content[0].text.includes("semantic embedding"));
  });

  test("forwards tags and importance to store", async () => {
    let received;
    const ctx = makeCtx({ insert: async (data) => { received = data; return makeMemory(data); } });
    await rememberHandler(ctx, {
      type: "preference", title: "T", content: "C", tags: ["a", "b"], importance: 5,
    });
    assert.deepEqual(received.tags, ["a", "b"]);
    assert.equal(received.importance, 5);
  });

  test("defaults type to 'fact' when omitted (weak models skip it)", async () => {
    let received;
    const ctx = makeCtx({ insert: async (data) => { received = data; return makeMemory(data); } });
    const result = await rememberHandler(ctx, { title: "Meeting", content: "tonight at 21:00" });
    assert.equal(received.type, "fact");
    assert.match(result.content[0].text, /Memory saved \[fact\]/);
  });

  test("a secret is refused: nothing saved, the reason says why, the secret is not repeated or logged", async (t) => {
    const logs = captureLogs(t);
    const insert = mock.fn(async (data) => makeMemory(data));
    const result = await rememberHandler(makeCtx({ insert }), { title: "API key", content: `My key is ${SECRET}.` });
    assert.equal(insert.mock.callCount(), 0);
    assert.match(result.content[0].text, /secret/i);
    assert.ok(!JSON.stringify(result).includes(SECRET));
    assert.ok(!logs().includes(SECRET));
  });

  test("a secret in the title is refused too", async () => {
    const insert = mock.fn(async (data) => makeMemory(data));
    const result = await rememberHandler(makeCtx({ insert }), { title: `key ${SECRET}`, content: "My API key." });
    assert.equal(insert.mock.callCount(), 0);
    assert.match(result.content[0].text, /secret/i);
  });

  test("the same fact twice -> no new row; the old id comes back with duplicate: true", async () => {
    const insert = mock.fn(async (data) => makeMemory(data));
    const recall = mock.fn(async () => [{ ...makeMemory({ id: KNOWN_ID, title: "Dentist" }), similarity: 0.86 }]);
    const result = await rememberHandler(makeCtx({ insert, recall }), { title: "Dentist", content: "My dentist is Dr. Ivanova." });
    assert.equal(insert.mock.callCount(), 0);
    assert.deepEqual(result.structuredContent, { id: KNOWN_ID, duplicate: true });
    assert.match(result.content[0].text, new RegExp(KNOWN_ID));
    assert.match(result.content[0].text, /duplicate/i);
    assert.match(result.content[0].text, /update_memory/);
  });

  test("the duplicate check is one semantic lookup with the stored vector shape", async () => {
    const recall = mock.fn(async () => []);
    let embedded;
    const ctx = { ...makeCtx({ recall }), generateEmbedding: async (text) => { embedded = text; return [0.1, 0.2, 0.3]; } };
    await rememberHandler(ctx, { title: "Dentist", content: "My dentist is Dr. Ivanova." });
    assert.equal(embedded, "Dentist. My dentist is Dr. Ivanova.");
    assert.equal(recall.mock.callCount(), 1);
    const args = recall.mock.calls[0].arguments[0];
    assert.equal(args.mode, "semantic");
    assert.equal(args.limit, 1);
    assert.deepEqual(args.queryEmbedding, [0.1, 0.2, 0.3]);
  });

  test("a near fact below the bar is saved as a new row", async () => {
    const insert = mock.fn(async (data) => makeMemory(data));
    const recall = async () => [{ ...makeMemory({ id: KNOWN_ID }), similarity: 0.79 }];
    const result = await rememberHandler(makeCtx({ insert, recall }), { title: "Vet", content: "My vet is Dr. Petrova." });
    assert.equal(insert.mock.callCount(), 1);
    assert.equal(result.structuredContent, undefined);
  });

  test("APERIO_REMEMBER_DUP_SCORE moves the bar", async (t) => {
    const old = process.env.APERIO_REMEMBER_DUP_SCORE;
    process.env.APERIO_REMEMBER_DUP_SCORE = "0.95";
    t.after(() => { if (old === undefined) delete process.env.APERIO_REMEMBER_DUP_SCORE; else process.env.APERIO_REMEMBER_DUP_SCORE = old; });
    const insert = mock.fn(async (data) => makeMemory(data));
    const recall = async () => [{ ...makeMemory({ id: KNOWN_ID }), similarity: 0.9 }];
    await rememberHandler(makeCtx({ insert, recall }), { title: "Dentist", content: "My dentist is Dr. Ivanova." });
    assert.equal(insert.mock.callCount(), 1);
  });

  test("no embedding -> no duplicate check, the row is saved", async () => {
    const recall = mock.fn(async () => [{ ...makeMemory(), similarity: 1 }]);
    const insert = mock.fn(async (data) => makeMemory(data));
    const ctx = { ...makeCtx({ recall, insert }), generateEmbedding: async () => null };
    await rememberHandler(ctx, { title: "T", content: "C" });
    assert.equal(recall.mock.callCount(), 0);
    assert.equal(insert.mock.callCount(), 1);
  });
});

describe("proposeMemoryHandler secret check", () => {
  test("a secret is refused: nothing goes to the inbox, the secret is not repeated", async () => {
    const insertPending = mock.fn(async (data) => ({ id: KNOWN_ID, ...data }));
    const result = await proposeMemoryHandler(makeCtx({ insertPending }), { title: "Key", content: `password: ${SECRET}` });
    assert.equal(insertPending.mock.callCount(), 0);
    assert.match(result.content[0].text, /secret/i);
    assert.ok(!JSON.stringify(result).includes(SECRET));
  });
});

// ─── recallHandler ────────────────────────────────────────────────────────────

describe("recallHandler", () => {
  test("returns 'No memories found' when store returns empty", async () => {
    const result = await recallHandler(makeCtx(), { query: "anything" });
    assert.ok(result.content[0].text.includes("No memories found"));
  });

  test("formats and returns memories when rows exist", async () => {
    const ctx = makeCtx({
      recall: async () => [makeMemory({ similarity: 0.95 })],
    });
    const result = await recallHandler(ctx, { query: "test" });
    const text = result.content[0].text;
    assert.ok(text.includes("[FACT]"));
    assert.ok(text.includes("Test title"));
    assert.ok(text.includes("95.0%"));
    assert.ok(text.includes("testing"));
  });

  test("skips embedding when vectorEnabled is false", async () => {
    let embeddingCalled = false;
    const ctx = {
      store: makeStore({ recall: async () => [] }),
      generateEmbedding: async () => { embeddingCalled = true; return [0.1]; },
      vectorEnabled: () => false,
    };
    await recallHandler(ctx, { query: "test" });
    assert.equal(embeddingCalled, false);
  });

  test("skips embedding when search_mode is fulltext", async () => {
    let embeddingCalled = false;
    const ctx = {
      store: makeStore({ recall: async () => [] }),
      generateEmbedding: async () => { embeddingCalled = true; return [0.1]; },
      vectorEnabled: () => true,
    };
    await recallHandler(ctx, { query: "test", search_mode: "fulltext" });
    assert.equal(embeddingCalled, false);
  });

  test("min_score leaves out semantic rows below the bar", async () => {
    const ctx = makeCtx({
      recall: async () => [
        makeMemory({ id: "aaaaaaaa-0000-4000-8000-000000000011", title: "Close match", similarity: 0.71 }),
        makeMemory({ id: "aaaaaaaa-0000-4000-8000-000000000012", title: "Joke noise", similarity: 0.42 }),
      ],
    });
    const text = (await recallHandler(ctx, { query: "tell me a joke", search_mode: "semantic", min_score: 0.5 })).content[0].text;
    assert.match(text, /Close match/);
    assert.doesNotMatch(text, /Joke noise/);
  });

  test("min_score with nothing above the bar says no memories were found", async () => {
    const ctx = makeCtx({ recall: async () => [makeMemory({ similarity: 0.3 })] });
    const text = (await recallHandler(ctx, { query: "hello", search_mode: "semantic", min_score: 0.5 })).content[0].text;
    assert.match(text, /No memories found/);
  });

  test("min_score is ignored outside semantic mode, where scores are relative to the best row", async () => {
    const ctx = makeCtx({ recall: async () => [makeMemory({ title: "Relative row", similarity: 0.2 })] });
    const text = (await recallHandler(ctx, { query: "anything", search_mode: "auto", min_score: 0.5 })).content[0].text;
    assert.match(text, /Relative row/);
  });

  test("applies default limit of 10 when not specified", async () => {
    let capturedLimit;
    const ctx = makeCtx({ recall: async ({ limit }) => { capturedLimit = limit; return []; } });
    await recallHandler(ctx, {});
    assert.equal(capturedLimit, 10);
  });

  test("formats rows without similarity score (full-text path)", async () => {
    const ctx = makeCtx({
      recall: async () => [makeMemory()], // no similarity field
    });
    const result = await recallHandler(ctx, { query: "test", search_mode: "fulltext" });
    assert.ok(!result.content[0].text.includes("similarity"));
  });

  test("no-query recall appends a preview footer when more memories exist", async () => {
    const ctx = makeCtx({
      recall: async () => [makeMemory()],            // 1 row returned
      counts: async () => ({ total: 70, embedded: 65, current: 67 }),
    });
    const text = (await recallHandler(ctx, { limit: 5 })).content[0].text;
    assert.ok(text.includes("Preview only: showing the 1 highest-priority of 67"),
      "footer must report shown-of-total so the model knows the listing is partial");
  });

  test("no footer when a query is supplied (semantic search, not core-context load)", async () => {
    const ctx = makeCtx({
      recall: async () => [makeMemory()],
      counts: async () => ({ total: 70, embedded: 65, current: 67 }),
    });
    const text = (await recallHandler(ctx, { query: "meeting", limit: 5 })).content[0].text;
    assert.ok(!text.includes("Preview only"), "query recalls already search the full store");
  });

  test("no footer when the returned rows are the whole store", async () => {
    const ctx = makeCtx({
      recall: async () => [makeMemory(), makeMemory({ id: "b" })],
      counts: async () => ({ total: 2, embedded: 2, current: 2 }),
    });
    const text = (await recallHandler(ctx, { limit: 5 })).content[0].text;
    assert.ok(!text.includes("Preview only"));
  });

  // PRIVACY-01 — local-only tag filtering by provider locality
  const taggedRows = () => [
    makeMemory({ id: "pub", title: "Public note", tags: ["work"], tier: 1 }),
    makeMemory({ id: "sec", title: "Secret note", tags: ["Local-Only"], tier: 2 }),
  ];

  test("cloud provider hides memories tagged local-only", async () => {
    const ctx = { ...makeCtx({ recall: async () => taggedRows() }), providerIsLocal: false };
    const text = (await recallHandler(ctx, { query: "x" })).content[0].text;
    assert.ok(text.includes("Public note"));
    assert.ok(!text.includes("Secret note"), "local-only memory must not reach a cloud model");
  });

  test("local provider surfaces local-only memories", async () => {
    const ctx = { ...makeCtx({ recall: async () => taggedRows() }), providerIsLocal: true };
    const text = (await recallHandler(ctx, { query: "x" })).content[0].text;
    assert.ok(text.includes("Public note") && text.includes("Secret note"));
  });

  test("absent providerIsLocal defaults to surfacing everything (back-compat)", async () => {
    const ctx = makeCtx({ recall: async () => taggedRows() }); // no providerIsLocal
    const text = (await recallHandler(ctx, { query: "x" })).content[0].text;
    assert.ok(text.includes("Secret note"));
  });

  test("filtering everything out returns the empty message", async () => {
    const ctx = {
      ...makeCtx({ recall: async () => [makeMemory({ tags: ["local-only"], tier: 2 })] }),
      providerIsLocal: false,
    };
    const text = (await recallHandler(ctx, { query: "x" })).content[0].text;
    assert.equal(text, "No memories found.");
  });

  // Issue #531 — redact mode must hand back a restore()-able map, not just
  // scrub the outgoing text. This is the *response path* half of the fix
  // (lib/agent/index.js + tool-hooks.js restore() using this map); this
  // block only pins recallHandler's own contract.
  describe("redact mode (APERIO_CLOUD_SENSITIVE_MODE=redact)", () => {
    let previousMode;
    test.beforeEach(() => { previousMode = process.env.APERIO_CLOUD_SENSITIVE_MODE; process.env.APERIO_CLOUD_SENSITIVE_MODE = "redact"; });
    test.afterEach(() => {
      if (previousMode === undefined) delete process.env.APERIO_CLOUD_SENSITIVE_MODE;
      else process.env.APERIO_CLOUD_SENSITIVE_MODE = previousMode;
    });

    // Review round 2, P1: the public CallToolResult (what a standalone
    // cloud-backed MCP client — Claude Desktop, Cursor, … — receives
    // verbatim) must never carry the actual redaction map, only an opaque
    // lookup id. The real map is fetched separately via takeRedactionMap(),
    // exactly as mcp/index.js's "aperio/takeRedactionMap" side channel does
    // for the real agent.
    test("tier-2 content is scrubbed in the outgoing text; the public result carries only an opaque correlation id, never the map", async () => {
      const ctx = {
        ...makeCtx({ recall: async () => [makeMemory({ tier: 2, content: "call me at alice@example.com" })] }),
        providerIsLocal: false,
      };
      const result = await recallHandler(ctx, { query: "x" });
      const text = result.content[0].text;
      assert.ok(!text.includes("alice@example.com"), "raw PII must not reach a cloud model");
      assert.ok(/«[0-9a-f-]{36}_0_EMAIL_0»/.test(text), "a placeholder token must stand in for it");

      const sc = result.structuredContent;
      assert.equal(typeof sc.redactionCorrelationId, "string");
      assert.equal(sc.redactionMap, undefined, "the actual map must never be in the public result");
      assert.equal(JSON.stringify(result).includes("alice@example.com"), false,
        "no raw PII anywhere in the serialized public result");

      const map = new Map(Object.entries(takeRedactionMap(sc.redactionCorrelationId)));
      assert.ok(restore(text, map).includes("call me at alice@example.com"),
        "restore() using the redeemed map must reproduce the original content");
    });

    test("the correlation id is single-use — redeeming it twice returns null the second time", async () => {
      const ctx = {
        ...makeCtx({ recall: async () => [makeMemory({ tier: 2, content: "alice@example.com" })] }),
        providerIsLocal: false,
      };
      const { structuredContent } = await recallHandler(ctx, { query: "x" });
      assert.ok(takeRedactionMap(structuredContent.redactionCorrelationId), "first redemption succeeds");
      assert.equal(takeRedactionMap(structuredContent.redactionCorrelationId), null,
        "a replayed/leaked id must be worthless the second time");
    });

    test("an unknown correlation id redeems to null", () => {
      assert.equal(takeRedactionMap("not-a-real-id"), null);
    });

    test("two rows in ONE recall call do not collide on the same placeholder token", async () => {
      const ctx = {
        ...makeCtx({
          recall: async () => [
            makeMemory({ id: "a", tier: 2, content: "alice@example.com" }),
            makeMemory({ id: "b", tier: 2, content: "bob@example.com" }),
          ],
        }),
        providerIsLocal: false,
      };
      const result = await recallHandler(ctx, { query: "x" });
      const map = new Map(Object.entries(takeRedactionMap(result.structuredContent.redactionCorrelationId)));
      assert.equal(map.size, 2, "both rows' tokens must survive the merge, not overwrite each other");

      const restored = restore(result.content[0].text, map);
      assert.ok(restored.includes("alice@example.com"));
      assert.ok(restored.includes("bob@example.com"));
    });

    // Review round 2, P2: the model can call recall more than once in the
    // same turn. Each call independently restarts its own row index at 0,
    // so two SEPARATE calls used to be able to mint the identical token
    // (e.g. «0_EMAIL_0» from both) — the agent loop merges every call's map
    // into one turn-wide Map via .set(), so the second call would silently
    // clobber the first entry and both placeholders would restore to the
    // wrong email. Each call now gets its own random correlation id woven
    // into every token it mints, so no two calls can ever collide.
    test("two SEPARATE recall calls in the same turn mint non-colliding tokens", async () => {
      const ctx = {
        ...makeCtx({ recall: async () => [makeMemory({ id: "a", tier: 2, content: "alice@example.com" })] }),
        providerIsLocal: false,
      };
      const first = await recallHandler(ctx, { query: "x" });
      const second = await recallHandler(ctx, { query: "y" }); // same shape — same row idx (0), different call

      assert.notEqual(first.structuredContent.redactionCorrelationId, second.structuredContent.redactionCorrelationId);

      const [firstToken] = Object.keys(takeRedactionMap(first.structuredContent.redactionCorrelationId));
      const [secondToken] = Object.keys(takeRedactionMap(second.structuredContent.redactionCorrelationId));
      assert.notEqual(firstToken, secondToken, "identical row shape across two calls must not mint the same token");

      // Simulate the agent loop's turn-wide merge (tool-hooks.js) — both
      // entries must survive, not overwrite each other.
      const turnMap = new Map();
      turnMap.set(firstToken, "alice@example.com");
      turnMap.set(secondToken, "alice@example.com"); // same original value here, but a DIFFERENT key
      assert.equal(turnMap.size, 2);
    });

    test("withhold mode (default) attaches no structuredContent — nothing to restore", async () => {
      process.env.APERIO_CLOUD_SENSITIVE_MODE = "withhold";
      const ctx = {
        ...makeCtx({ recall: async () => [makeMemory({ tier: 1, content: "plain note" })] }),
        providerIsLocal: false,
      };
      const result = await recallHandler(ctx, { query: "x" });
      assert.equal(result.structuredContent, undefined);
    });

    // Review round 3, P2: a lazy "prune on next read" sweep never fires for
    // an entry nobody ever reads again (a standalone client that ignores the
    // id, or the agent crashing before it asks) — the map would then hold
    // real PII forever. Each entry now schedules its OWN deletion at
    // insertion time, so it disappears on its own even with zero reads.
    test("an abandoned correlation id is actively expired after its TTL — never redeemed, no other read triggers it", async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const ctx = {
        ...makeCtx({ recall: async () => [makeMemory({ tier: 2, content: "alice@example.com" })] }),
        providerIsLocal: false,
      };
      const { structuredContent } = await recallHandler(ctx, { query: "x" });

      t.mock.timers.tick(20 * 60_000); // the full TTL, with nothing else ever calling takeRedactionMap

      assert.equal(
        takeRedactionMap(structuredContent.redactionCorrelationId), null,
        "the scheduled expiry must have deleted it on its own — proactive, not contingent on some other read"
      );
    });

    test("redeeming before the TTL cancels the scheduled expiry — no dangling timer fires later", async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const ctx = {
        ...makeCtx({ recall: async () => [makeMemory({ tier: 2, content: "alice@example.com" })] }),
        providerIsLocal: false,
      };
      const { structuredContent } = await recallHandler(ctx, { query: "x" });

      const map = takeRedactionMap(structuredContent.redactionCorrelationId);
      assert.ok(map, "redeeming well within the TTL must succeed");

      // The expiry timer firing later (against an already-redeemed, already-
      // deleted file) must not throw or otherwise misbehave.
      assert.doesNotThrow(() => t.mock.timers.tick(20 * 60_000));
    });
  });
});

// ─── updateMemoryHandler ──────────────────────────────────────────────────────

describe("updateMemoryHandler", () => {
  test("returns error when memory id does not exist", async () => {
    const ctx = makeCtx({ getById: async () => null });
    const result = await updateMemoryHandler(ctx, { id: MISSING_ID, title: "X" });
    assert.ok(result.content[0].text.includes("❌ No memory found"));
    assert.match(result.content[0].text, /call recall/i);
  });

  test("an unknown id with vectors off still names the id and hints recall", async () => {
    const ctx = makeCtx({ update: async (id) => { throw new Error(`Memory ${id} not found`); } }, { vectorOn: false });
    const result = await updateMemoryHandler(ctx, { id: MISSING_ID, tags: ["x"] });
    assert.match(result.content[0].text, /id/);
    assert.match(result.content[0].text, /call recall/i);
  });

  test("a malformed id names the field and hints recall; the store is not touched", async () => {
    const update = mock.fn(async () => makeMemory());
    const result = await updateMemoryHandler(makeCtx({ update }), { id: "missing-id", title: "X" });
    assert.equal(update.mock.callCount(), 0);
    assert.match(result.content[0].text, /\bid\b/);
    assert.match(result.content[0].text, /UUID/);
    assert.match(result.content[0].text, /call recall/i);
  });

  test("returns error when no fields are provided, naming the fields it accepts", async () => {
    const result = await updateMemoryHandler(makeCtx(), { id: KNOWN_ID });
    assert.ok(result.content[0].text.includes("❌ No fields to update"));
    assert.match(result.content[0].text, /title, content, tags, importance/);
  });

  test("a secret in new content or title is refused: nothing updated, secret not repeated or logged", async (t) => {
    const logs = captureLogs(t);
    for (const field of ["content", "title"]) {
      const update = mock.fn(async () => makeMemory());
      const result = await updateMemoryHandler(makeCtx({ update }), { id: KNOWN_ID, [field]: `My key is ${SECRET}.` });
      assert.equal(update.mock.callCount(), 0, field);
      assert.match(result.content[0].text, /secret/i);
      assert.ok(!JSON.stringify(result).includes(SECRET));
    }
    assert.ok(!logs().includes(SECRET));
  });

  test("updates title and returns confirmation", async () => {
    const result = await updateMemoryHandler(makeCtx(), {
      id: KNOWN_ID, title: "New title",
    });
    assert.ok(result.content[0].text.includes("✅ Updated"));
    assert.ok(result.content[0].text.includes("New title"));
  });

  test("updates content and regenerates embedding when vectorEnabled", async () => {
    let embeddingCalled = false;
    const ctx = {
      store: makeStore(),
      generateEmbedding: async () => { embeddingCalled = true; return [0.1]; },
      vectorEnabled: () => true,
    };
    await updateMemoryHandler(ctx, { id: KNOWN_ID, content: "Updated content" });
    assert.equal(embeddingCalled, true);
  });

  test("does not regenerate embedding when vectorEnabled is false", async () => {
    let embeddingCalled = false;
    const ctx = {
      store: makeStore(),
      generateEmbedding: async () => { embeddingCalled = true; return [0.1]; },
      vectorEnabled: () => false,
    };
    await updateMemoryHandler(ctx, { id: KNOWN_ID, content: "Updated" });
    assert.equal(embeddingCalled, false);
  });

  test("updates tags and importance without regenerating embedding", async () => {
    let embeddingCalled = false;
    const ctx = {
      store: makeStore(),
      generateEmbedding: async () => { embeddingCalled = true; return [0.1]; },
      vectorEnabled: () => true,
    };
    await updateMemoryHandler(ctx, { id: KNOWN_ID, tags: ["new"], importance: 4 });
    assert.equal(embeddingCalled, false);
  });
});

// ─── forgetHandler ────────────────────────────────────────────────────────────

describe("forgetHandler", () => {
  test("returns confirmation when memory is deleted", async () => {
    const result = await forgetHandler(makeCtx(), { id: KNOWN_ID });
    assert.ok(result.content[0].text.includes("🗑️ Forgotten"));
    assert.ok(result.content[0].text.includes("Test title"));
  });

  test("returns error when memory id does not exist", async () => {
    const ctx = makeCtx({ delete: async () => null });
    const result = await forgetHandler(ctx, { id: MISSING_ID });
    assert.ok(result.content[0].text.includes("❌ No memory found"));
    assert.match(result.content[0].text, /call recall/i);
  });

  test("a malformed id names the field and hints recall; nothing is deleted", async () => {
    const del = mock.fn(async () => "Test title");
    const result = await forgetHandler(makeCtx({ delete: del }), { id: "missing-id" });
    assert.equal(del.mock.callCount(), 0);
    assert.match(result.content[0].text, /UUID/);
    assert.match(result.content[0].text, /call recall/i);
  });
});

// ─── backfillHandler ─────────────────────────────────────────────────────────

describe("backfillHandler", () => {
  test("returns error when vector search is not enabled", async () => {
    const ctx = makeCtx({}, { vectorOn: false });
    const result = await backfillHandler(ctx, {});
    assert.ok(result.content[0].text.includes("❌ Vector search not enabled"));
  });

  test("returns success when no pending memories exist", async () => {
    const result = await backfillHandler(makeCtx(), {});
    assert.ok(result.content[0].text.includes("✅ All memories already have embeddings"));
  });

  test("embeds pending memories and reports success count", async () => {
    const pending = [
      { id: "1", title: "A", content: "Content A" },
      { id: "2", title: "B", content: "Content B" },
    ];
    const ctx = makeCtx({ listWithoutEmbeddings: async () => pending });
    const result = await backfillHandler(ctx, { limit: 10 });
    const text = result.content[0].text;
    assert.ok(text.includes("✅ Backfill complete"));
    assert.ok(text.includes("2 embedded"));
    assert.ok(text.includes("0 failed"));
  });

  test("counts failed embeddings when generateEmbedding returns null", async () => {
    const pending = [{ id: "1", title: "A", content: "C" }];
    const ctx = {
      store: makeStore({ listWithoutEmbeddings: async () => pending }),
      generateEmbedding: async () => null,
      vectorEnabled: () => true,
    };
    const result = await backfillHandler(ctx, {});
    assert.ok(result.content[0].text.includes("1 failed"));
    assert.ok(result.content[0].text.includes("0 embedded"));
  });

  test("respects limit and slices pending list", async () => {
    const pending = Array.from({ length: 10 }, (_, i) => ({ id: String(i), title: "T", content: "C" }));
    let processed = 0;
    const ctx = {
      store: makeStore({
        listWithoutEmbeddings: async () => pending,
        setEmbedding: async () => { processed++; },
      }),
      generateEmbedding: async () => [0.1],
      vectorEnabled: () => true,
    };
    await backfillHandler(ctx, { limit: 3 });
    assert.equal(processed, 3);
  });
});

// ─── dedupHandler ─────────────────────────────────────────────────────────────

describe("dedupHandler", () => {
  test("returns error when vector search is not enabled", async () => {
    const ctx = makeCtx({}, { vectorOn: false });
    const result = await dedupHandler(ctx, {});
    assert.ok(result.content[0].text.includes("❌ Vector search not enabled"));
  });

  test("returns success message when no duplicates found", async () => {
    const result = await dedupHandler(makeCtx(), { threshold: 0.97 });
    assert.ok(result.content[0].text.includes("✅ No duplicates found"));
    assert.ok(result.content[0].text.includes("97%"));
  });

  test("reports duplicate pairs in dry_run mode without merging", async () => {
    const pairs = [{
      similarity: 0.99, id_a: "1", id_b: "2",
      type_a: "fact", type_b: "fact",
      title_a: "Same A", title_b: "Same B",
    }];
    const ctx = makeCtx({ findDuplicates: async () => pairs });
    const result = await dedupHandler(ctx, { dry_run: true });
    const text = result.content[0].text;
    assert.ok(text.includes("99.0% similar"));
    assert.ok(text.includes("Same A"));
    assert.ok(text.includes("Same B"));
    assert.ok(text.includes("dry_run=false"));
  });

  test("merges duplicates when dry_run is false", async () => {
    let mergedPair;
    const pairs = [{
      similarity: 0.99, id_a: "1", id_b: "2",
      type_a: "fact", type_b: "fact",
      title_a: "Dup A", title_b: "Dup B",
    }];
    const ctx = makeCtx({
      findDuplicates: async () => pairs,
      mergeDuplicate: async (a, b) => { mergedPair = [a, b]; return { changed: false }; },
    });
    const result = await dedupHandler(ctx, { dry_run: false });
    assert.ok(result.content[0].text.includes("🧹 Merged 1"));
    assert.deepEqual(mergedPair, ["1", "2"]);
  });

  test("counts only real merges, and makes a new vector for changed text", async () => {
    const pair = (id_a, id_b) => ({ similarity: 0.99, id_a, id_b, type_a: "fact", type_b: "fact", title_a: id_a, title_b: id_b });
    const queued = [];
    const ctx = {
      ...makeCtx({
        findDuplicates: async () => [pair("1", "2"), pair("2", "3")],
        mergeDuplicate: async (a) => (a === "1" ? { id: "1", title: "One", content: "x | y", tier: 1, changed: true } : null),
      }),
      embeddingQueue: { enqueue: (...args) => queued.push(args) },
    };
    const text = (await dedupHandler(ctx, { dry_run: false })).content[0].text;
    assert.match(text, /Merged 1 duplicate/);
    assert.match(text, /Left 1 pair/);
    assert.deepEqual(queued, [["1", "One. x | y", 1]]);
  });
});

describe("private memories and the cloud embedder", () => {
  const countingCtx = (storeOverrides = {}) => {
    const sent = [];
    const ctx = { ...makeCtx(storeOverrides), generateEmbedding: async (text) => { sent.push(text); return [0.1, 0.2, 0.3]; } };
    return { ctx, sent };
  };

  for (const extra of [{ tier: 2 }, { tier: 3 }, { tags: ["local-only"] }]) {
    test(`remember with ${JSON.stringify(extra)} sends nothing to Voyage`, async (t) => {
      useEmbedder(t, "voyage");
      const { ctx, sent } = countingCtx();
      const result = await rememberHandler(ctx, { type: "fact", title: "T", content: "C", ...extra });
      assert.deepEqual(sent, []);
      assert.match(result.content[0].text, /Memory saved.*not sent to the cloud/);
    });
  }

  test("a normal memory still goes to Voyage", async (t) => {
    useEmbedder(t, "voyage");
    const { ctx, sent } = countingCtx();
    await rememberHandler(ctx, { type: "fact", title: "T", content: "C" });
    assert.deepEqual(sent, ["T. C"]);
  });

  test("the local embedder still gets a private memory", async (t) => {
    useEmbedder(t, "transformers");
    const { ctx, sent } = countingCtx();
    await rememberHandler(ctx, { type: "fact", title: "T", content: "C", tier: 3 });
    assert.deepEqual(sent, ["T. C"]);
  });

  test("an update of a private memory sends nothing to Voyage", async (t) => {
    useEmbedder(t, "voyage");
    const { ctx, sent } = countingCtx({ getById: async () => makeMemory({ tier: 3 }) });
    await updateMemoryHandler(ctx, { id: makeMemory().id, content: "new private text" });
    assert.deepEqual(sent, []);
  });

  test("backfill asks only for normal memories", async (t) => {
    useEmbedder(t, "voyage");
    const asked = [];
    const { ctx } = countingCtx({ listWithoutEmbeddings: async (args) => { asked.push(args?.maxTier); return []; } });
    await backfillHandler(ctx, {});
    assert.deepEqual(asked, [1]);
  });
});

describe("redact-mode placeholders in memory writes", () => {
  const TOKEN = "«0f0e0d0c-0b0a-4908-8706-050403020100_0_EMAIL_0»";

  test("remember, propose and update refuse text with a placeholder", async () => {
    const writes = [];
    const spy = async (...args) => { writes.push(args); return makeMemory(); };
    const ctx = makeCtx({ insert: spy, insertPending: spy, update: spy });
    for (const call of [
      rememberHandler(ctx, { title: "T", content: TOKEN }),
      proposeMemoryHandler(ctx, { title: TOKEN, content: "C" }),
      updateMemoryHandler(ctx, { id: makeMemory().id, content: TOKEN }),
    ]) assert.match((await call).content[0].text, /^❌ .*hidden/);
    assert.deepEqual(writes, []);
  });

  test("an update can raise the tier of a memory, but not lower it", async () => {
    for (const [current, asked, saved] of [[1, 2, 2], [3, 2, 3]]) {
      const inputs = [];
      const ctx = makeCtx({
        getById: async () => makeMemory({ tier: current }),
        update: async (_id, input) => { inputs.push(input); return makeMemory(); },
      });
      await updateMemoryHandler(ctx, { id: makeMemory().id, content: "C", tier: asked });
      assert.equal(inputs[0].tier, saved);
    }
  });
});

describe("private titles and cloud callers (F-R4-A12-3)", () => {
  const cloud = (overrides) => ({ ...makeCtx(overrides), providerIsLocal: false });
  const local = (overrides) => ({ ...makeCtx(overrides), providerIsLocal: true });
  const pair = (title, tier_b) => ({ id_a: "a", title_a: "Open", type_a: "fact", tier_a: 1, id_b: title, title_b: title, type_b: "fact", tier_b, similarity: 0.99 });
  const PAIRS = [pair("Open twin", 1), pair("Sensitive twin", 2), pair("Private twin", 3)];

  test("deduplicate_memories shows and merges only normal pairs for a cloud model", async () => {
    const merged = [];
    const store = { findDuplicates: async () => PAIRS, mergeDuplicate: async (_a, b) => { merged.push(b); return { changed: false }; } };
    const text = (await dedupHandler(cloud(store), { dry_run: false })).content[0].text;
    assert.match(text, /Open twin/);
    assert.doesNotMatch(text, /Sensitive twin|Private twin/);
    assert.deepEqual(merged, ["Open twin"]);
    assert.match((await dedupHandler(local(store), {})).content[0].text, /Private twin/);
  });

  test("remember does not show the title or id of a private duplicate to a cloud model", async () => {
    const store = { recall: async () => [makeMemory({ title: "Private twin", tier: 3, similarity: 0.999 })] };
    const result = await rememberHandler(cloud(store), { title: "T", content: "C" });
    assert.match(result.content[0].text, /Already saved/);
    assert.ok(!JSON.stringify(result).includes("Private twin"));
    assert.ok(!JSON.stringify(result).includes(makeMemory().id));
    assert.match((await rememberHandler(local(store), { title: "T", content: "C" })).content[0].text, /Private twin/);
  });

  test("recall in redact mode hides personal data in the title, and both values can be restored", async (t) => {
    process.env.APERIO_CLOUD_SENSITIVE_MODE = "redact";
    t.after(() => { delete process.env.APERIO_CLOUD_SENSITIVE_MODE; });
    const row = makeMemory({ tier: 2, title: "Mail alice@example.com", content: "Mail bob@example.com" });
    const result = await recallHandler(cloud({ recall: async () => [row] }), {});
    const text = result.content[0].text;
    assert.doesNotMatch(text, /@example\.com/);
    const map = takeRedactionMap(result.structuredContent.redactionCorrelationId);
    const shown = restore(text, new Map(Object.entries(map)));
    assert.match(shown, /alice@example\.com/);
    assert.match(shown, /bob@example\.com/);
  });
});
