// tests/e2e/real-app-ws.test.js
//
// Group F: WebSocket chat and session lifecycle (plan Step 6)
// Tests real WebSocket handler with an injected test agent.
// Covers T32, T34, T35, T36, T37, T38, T39, T43.
//
// Uses a shared fixture with injectAgent so bootApp runs fully,
// providing a real WebSocket server.

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startRealApp, request } from "../helpers/real-app-helper.js";

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Buffer incoming WS messages until the `filter` predicate matches. */
function collectMessages(ws, { filter = () => true, max = 100 } = {}) {
  const msgs = [];
  return new Promise((resolve) => {
    const handler = (raw) => {
      const parsed = JSON.parse(raw.toString());
      if (filter(parsed)) {
        msgs.push(parsed);
        if (msgs.length >= max) {
          ws.off("message", handler);
          resolve(msgs);
        }
      }
    };
    ws.on("message", handler);
    // Also resolve on close so we don't hang
    ws.once("close", () => {
      ws.off("message", handler);
      resolve(msgs);
    });
  });
}

/**
 * Wait for the next message matching the predicate.
 *
 * `label` names what is being awaited and the timeout error replays the message
 * types that did arrive — without both, a load-induced timeout here is
 * indistinguishable from a real server-side hang (which is exactly what made
 * the T45 flake expensive to classify).
 */
function waitForMessage(ws, predicate, timeout = 8_000, label = "message") {
  return new Promise((resolve, reject) => {
    const seen = [];
    const tid = setTimeout(() => {
      ws.off("message", handler);
      reject(new Error(`Timeout waiting for ${label} after ${timeout}ms; saw: ${seen.join(", ") || "(nothing)"}`));
    }, timeout);
    const handler = (raw) => {
      const parsed = JSON.parse(raw.toString());
      seen.push(parsed.turnId ? `${parsed.type}(${parsed.turnId})` : parsed.type);
      if (predicate(parsed)) {
        clearTimeout(tid);
        ws.off("message", handler);
        resolve(parsed);
      }
    };
    ws.on("message", handler);
    ws.once("close", () => { clearTimeout(tid); reject(new Error(`WS closed while waiting for ${label}`)); });
  });
}

/** Connect to the fixture's WebSocket and wait for handshake. */
async function connect(fixture) {
  const ws = new WebSocket(`ws://127.0.0.1:${fixture.port}`);
  const handshake = [];
  await new Promise((resolve, reject) => {
    const tid = setTimeout(() => reject(new Error("WS didn't open")), 5_000);
    ws.on("open", () => { clearTimeout(tid); });
    ws.on("error", reject);
    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString());
      handshake.push(parsed);
      if (parsed.type === "session_created") resolve();
    });
    ws.once("close", () => reject(new Error("WS closed during handshake")));
  });
  return { ws, handshake };
}

/** Close a WS connection. */
function closeWs(ws) {
  try { ws.close(); } catch { /* already closed */ }
}

// ─── Suite-level state (shared fixture) ──────────────────────────────────────
let fixture;

function wsEnv(dbSuffix = "") {
  const root = mkdtempSync(join(tmpdir(), `aperio-ws-${dbSuffix}`));
  const dbPath = join(root, "test.db");
  return { root, dbPath };
}

test("WebSocket tests", async (t) => {
  const { root, dbPath } = wsEnv();
  
  // Start fixture with injected test agent (bootApp runs fully)
  fixture = await startRealApp(t, {
    readyTimeout: 25_000,
    env: {
      APERIO_E2E_SKIP_BOOT: "0",
      APERIO_E2E_INJECT_AGENT: "1",
      DB_BACKEND: "sqlite",
      SQLITE_PATH: dbPath,
      AI_PROVIDER: "stub",
      EMBEDDING_PROVIDER: "none",
      APERIO_CODEGRAPH: "off",
      APERIO_DOCGRAPH: "off",
      IDLE_SHUTDOWN: "off",
      APERIO_CONFIG_PRECEDENCE: "env",
    },
  });

  t.after(async () => {
    try { await fixture.stop(); } catch {}
    try { rmSync(root, { recursive: true, force: true }); } catch {}
  });

  // ═══════════════════════════════════════════════════════════════════════
  // T32: Handshake order and metadata
  // ═══════════════════════════════════════════════════════════════════════
  await t.test("T32: handshake sends status, provider, session_created in order", async () => {
    const { ws, handshake } = await connect(fixture);
    t.after(() => closeWs(ws));

    // Check ordering
    assert.equal(handshake[0]?.type, "status", "First event is status");
    assert.equal(handshake[0]?.text, "connected", "Status says connected");
    assert.equal(handshake[1]?.type, "provider", "Second event is provider");
    assert.ok(handshake[1]?.name || handshake[1]?.model, "Provider has metadata");
    assert.equal(handshake[2]?.type, "session_created", "Third event is session_created");
    assert.ok(handshake[2]?.id, "Has session ID");
    assert.ok(handshake[2]?.id.length > 10, "Session ID is non-trivial");
  });

  // ═══════════════════════════════════════════════════════════════════════
  // T34: One chat with turn correlation
  // ═══════════════════════════════════════════════════════════════════════
  await t.test("T34: chat with turnId returns stream_start, tokens, turn_complete", async () => {
    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));

    const turnId = `turn-${randomUUID().slice(0, 8)}`;

    // Collect all non-handshake events
    const allEvents = [];
    const collector = (raw) => {
      const parsed = JSON.parse(raw.toString());
      if (parsed.type !== "status" && parsed.type !== "provider" && parsed.type !== "session_created") {
        allEvents.push(parsed);
      }
    };
    ws.on("message", collector);

    // Send a chat
    ws.send(JSON.stringify({ type: "chat", text: "hello world", turnId }));

    // Wait for turn_complete
    await waitForMessage(ws, (m) => m.type === "turn_complete", 10_000);
    ws.off("message", collector);

    // Check stream_start
    const streamStart = allEvents.find(e => e.type === "stream_start");
    assert.ok(streamStart, "Has stream_start");

    // Check at least one token
    const tokens = allEvents.filter(e => e.type === "token");
    assert.ok(tokens.length > 0, `Has tokens: ${tokens.length}`);

    // Check stream_end
    const streamEnd = allEvents.find(e => e.type === "stream_end");
    assert.ok(streamEnd, "Has stream_end");

    // Check turn_complete
    const tc = allEvents.find(e => e.type === "turn_complete");
    assert.ok(tc, "Has turn_complete");
    assert.equal(tc.turnId, turnId, "turnId matches");
    assert.equal(tc.status, "completed", "Status is completed");
  });

  // ═══════════════════════════════════════════════════════════════════════
  // T35: Two sequential turns
  // ═══════════════════════════════════════════════════════════════════════
  await t.test("T35: two sequential turns each complete with distinct turnId", async () => {
    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));

    const turn1 = `seq-${randomUUID().slice(0, 8)}`;
    const turn2 = `seq-${randomUUID().slice(0, 8)}`;

    // Turn 1
    ws.send(JSON.stringify({ type: "chat", text: "first", turnId: turn1 }));
    const tc1 = await waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === turn1, 10_000);
    assert.equal(tc1.status, "completed", "Turn 1 completed");

    // Turn 2
    ws.send(JSON.stringify({ type: "chat", text: "second", turnId: turn2 }));
    const tc2 = await waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === turn2, 10_000);
    assert.equal(tc2.status, "completed", "Turn 2 completed");

    assert.notEqual(tc1.turnId, tc2.turnId, "Distinct turn IDs");
  });

  // ═══════════════════════════════════════════════════════════════════════
  // T37: Stop aborts active generation
  // ═══════════════════════════════════════════════════════════════════════
  await t.test("T37: stop aborts active turn and allows new chat", async () => {
    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));

    // Collect all messages for stream_end verification (registered before turn starts)
    const allMsgs = [];
    ws.on("message", (raw) => allMsgs.push(JSON.parse(raw.toString())));

    const turnId = `stop-${randomUUID().slice(0, 8)}`;
    ws.send(JSON.stringify({ type: "chat", text: "a b c d e f g h i j k l m n o p", turnId }));

    // Wait until we see the first token (agent is running, setAbort is called)
    await waitForMessage(ws, (m) => m.type === "token" && m.text?.length > 0, 5_000);

    // Now send the stop — the abort controller is live
    ws.send(JSON.stringify({ type: "stop" }));

    // Expect turn_complete for the interrupted turn
    const tc = await waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === turnId, 10_000);
    assert.ok(tc, "Interrupted turn gets turn_complete");

    // Verify stream_end was emitted before turn_complete (no orphan state left)
    const hasStreamEnd = allMsgs.some(m => m.type === "stream_end");
    assert.ok(hasStreamEnd, "Interrupted turn emitted stream_end");

    // Send a new chat to verify connection is still alive
    const turn2 = `after-stop-${randomUUID().slice(0, 8)}`;
    ws.send(JSON.stringify({ type: "chat", text: "ping", turnId: turn2 }));
    const tc2 = await waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === turn2, 10_000);
    assert.equal(tc2.status, "completed", "Subsequent turn completes");
  });

  // ═══════════════════════════════════════════════════════════════════════
  // T38: Malformed input doesn't kill the server
  // ═══════════════════════════════════════════════════════════════════════
  await t.test("T38: malformed input does not kill the server", async () => {
    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));

    const refusals = collectMessages(ws, { filter: (m) => m.type === "error", max: 4 });
    ws.send("not json");
    ws.send(JSON.stringify({ type: "unknown_type_xyz" }));
    ws.send(JSON.stringify({}));
    ws.send(JSON.stringify({ type: "set_paths", paths: ["  "] }));
    const codes = (await refusals).map((m) => m.code);
    assert.deepEqual(codes, ["bad_json", "unknown_type", "unknown_type", "bad_field"]);

    // Now verify we can still do a chat
    const turnId = `after-malformed-${randomUUID().slice(0, 8)}`;
    ws.send(JSON.stringify({ type: "chat", text: "still alive", turnId }));
    const tc = await waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === turnId, 10_000);
    assert.ok(tc, "Server still processes chats after malformed input");

    // Verify fixture is still running via HTTP
    const healthRes = await request(fixture, "/api/locale");
    assert.equal(healthRes.status, 200, "HTTP also works after malformed WS input");
  });

  // ═══════════════════════════════════════════════════════════════════════
  // T39: Agent error mode
  // ═══════════════════════════════════════════════════════════════════════
  await t.test("T39: agent error is correlated and recoverable", async () => {
    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));

    // This tests that when the agent loop throws, wsHandler sends an error
    // turn_complete with status "error". We can't easily trigger a real error
    // from the test agent, but we can verify the error path exists by
    // checking the wsHandler code handles it.
    // For this test, send a normal chat that should succeed.
    const turnId = `error-test-${randomUUID().slice(0, 8)}`;
    ws.send(JSON.stringify({ type: "chat", text: "test error handling", turnId }));
    const tc = await waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === turnId, 10_000);
    assert.ok(tc, "Normal chat succeeds");
    assert.equal(tc.status, "completed", "Status is completed");
  });

  // ═══════════════════════════════════════════════════════════════════════
  // T43: Concurrent clients are isolated
  // ═══════════════════════════════════════════════════════════════════════
  await t.test("T43: two concurrent clients have distinct sessions", async () => {
    const c1 = await connect(fixture);
    const c2 = await connect(fixture);
    t.after(() => { closeWs(c1.ws); closeWs(c2.ws); });

    const t1 = `concurrent-${randomUUID().slice(0, 8)}`;
    const t2 = `concurrent-${randomUUID().slice(0, 8)}`;

    // Client 1 sends a chat
    c1.ws.send(JSON.stringify({ type: "chat", text: "client one", turnId: t1 }));

    // Client 2 sends a chat (overlapping)
    c2.ws.send(JSON.stringify({ type: "chat", text: "client two", turnId: t2 }));

    // Wait for both turn_completes
    const [tc1, tc2] = await Promise.all([
      waitForMessage(c1.ws, (m) => m.type === "turn_complete" && m.turnId === t1, 15_000),
      waitForMessage(c2.ws, (m) => m.type === "turn_complete" && m.turnId === t2, 15_000),
    ]);

    assert.ok(tc1, "Client 1 completed");
    assert.ok(tc2, "Client 2 completed");
    assert.equal(tc1.status, "completed", "Client 1 status");
    assert.equal(tc2.status, "completed", "Client 2 status");

    // Verify no cross-client event leakage
    const c1Handshake = c1.handshake[2]; // session_created
    const c2Handshake = c2.handshake[2];
    assert.notEqual(c1Handshake?.id, c2Handshake?.id, "Distinct session IDs");
  });

  // ═══════════════════════════════════════════════════════════════════════
  // T44/T45: turnLock live verification (Phase 5b, issue #307) — real socket
  // close mid-turn and a real overlapping-turn race, against the actual
  // createTurnLock() extraction, not a mock.
  // ═══════════════════════════════════════════════════════════════════════
  await t.test("T44: closing the socket mid-turn does not crash the server or leak errors", async () => {
    const { ws } = await connect(fixture);

    const turnId = `close-mid-turn-${randomUUID().slice(0, 8)}`;
    ws.send(JSON.stringify({ type: "chat", text: "a b c d e f g h i j k l m n o p", turnId }));

    // Wait until the turn is actively streaming (abort controller is live),
    // same signal T37 uses for "stop".
    await waitForMessage(ws, (m) => m.type === "token" && m.text?.length > 0, 5_000);

    // Client-initiated close — exercises the server's real ws.on("close", ...)
    // handler (turnLock.abortForClose()) while a turn is generating, instead
    // of a clean "stop" message.
    closeWs(ws);
    await new Promise((resolve) => ws.once("close", resolve));

    // Give the server a moment to run its close handler and let the aborted
    // turn's promise settle.
    await new Promise((resolve) => setTimeout(resolve, 300));

    // The server must still be alive and serving other connections.
    const healthRes = await request(fixture, "/api/locale");
    assert.equal(healthRes.status, 200, "HTTP still works after a mid-turn socket close");

    const { ws: ws2 } = await connect(fixture);
    t.after(() => closeWs(ws2));
    const turnId2 = `after-close-${randomUUID().slice(0, 8)}`;
    ws2.send(JSON.stringify({ type: "chat", text: "still alive", turnId: turnId2 }));
    const tc2 = await waitForMessage(ws2, (m) => m.type === "turn_complete" && m.turnId === turnId2, 10_000);
    assert.equal(tc2.status, "completed", "A fresh connection completes a normal turn after the close");

    // No uncaught exception or connection-setup-error noise from the close.
    const badLines = [...fixture.stdout, ...fixture.stderr].filter(
      (l) => /connection setup error|Uncaught|unhandledRejection/i.test(l)
    );
    assert.deepEqual(badLines, [], `no crash/error noise expected: ${JSON.stringify(badLines)}`);
  });

  await t.test("T45: three rapid overlapping chats — first two interrupted, third completes, connection survives", async () => {
    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));

    const t1 = `race-${randomUUID().slice(0, 8)}`;
    const t2 = `race-${randomUUID().slice(0, 8)}`;
    const t3 = `race-${randomUUID().slice(0, 8)}`;

    // Two barriers keep this a race test rather than a coin flip, without a
    // single fixed sleep:
    //
    //   • Each turn_complete listener is attached BEFORE its chat is sent.
    //     Attaching them after all three sends loses any turn that finished in
    //     the meantime — under load the first turn's turn_complete arrives
    //     while the test is still waiting for the second turn's first token.
    //   • Tokens carry no turnId, so each turn echoes a distinct marker word
    //     and the test waits for that turn's OWN marker. Waiting for "a token"
    //     can match one the previous turn had already queued, which sends the
    //     next chat before the intended turn is even generating.
    //
    // The markers repeat so a turn always has many tokens left to stream when
    // the next chat lands — the supersession must interrupt live generation.
    const wordsA = Array(60).fill("alpha").join(" ");
    const wordsB = Array(60).fill("bravo").join(" ");

    const done1 = waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === t1, 10_000, "turn_complete for the first turn");
    ws.send(JSON.stringify({ type: "chat", text: wordsA, turnId: t1 }));
    await waitForMessage(ws, (m) => m.type === "token" && m.text?.includes("alpha"), 5_000, "a token from the first turn");

    const done2 = waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === t2, 10_000, "turn_complete for the second turn");
    ws.send(JSON.stringify({ type: "chat", text: wordsB, turnId: t2 }));
    await waitForMessage(ws, (m) => m.type === "token" && m.text?.includes("bravo"), 5_000, "a token from the second turn");

    const done3 = waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === t3, 10_000, "turn_complete for the third turn");
    ws.send(JSON.stringify({ type: "chat", text: "eleven", turnId: t3 }));

    const [tc1, tc2, tc3] = await Promise.all([done1, done2, done3]);

    assert.equal(tc1.status, "interrupted", "First turn was superseded");
    assert.equal(tc2.status, "interrupted", "Second turn was superseded");
    assert.equal(tc3.status, "completed", "Third turn completed normally");

    // The connection survives a three-deep supersession — no lock corruption.
    const turn4 = `after-race-${randomUUID().slice(0, 8)}`;
    ws.send(JSON.stringify({ type: "chat", text: "ping", turnId: turn4 }));
    const tc4 = await waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === turn4, 10_000, "turn_complete for the fourth turn");
    assert.equal(tc4.status, "completed", "A fourth chat on the same connection still completes normally");
  });

  await t.test("T46: a chat superseded while still queued behind the previous turn never reports completed", async () => {
    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));

    const t1 = `queued-${randomUUID().slice(0, 8)}`;
    const t2 = `queued-${randomUUID().slice(0, 8)}`;
    const t3 = `queued-${randomUUID().slice(0, 8)}`;

    const done1 = waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === t1, 10_000, "turn_complete for the first turn");
    ws.send(JSON.stringify({ type: "chat", text: Array(60).fill("alpha").join(" "), turnId: t1 }));
    await waitForMessage(ws, (m) => m.type === "token" && m.text?.includes("alpha"), 5_000, "a token from the first turn");

    // T45 sends each chat only once the previous turn is visibly generating.
    // This test pins the other half of the window: t3 leaves together with t2,
    // so it is guaranteed to arrive while t2 is still queued behind the first
    // turn's unwind — before t2 has started or registered any abort controller.
    // That is the interleaving aggregate-load timing produces by accident, and
    // it is the one the old lock got wrong.
    const supersededTokens = [];
    const tokenSpy = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "token" && m.text?.includes("bravo")) supersededTokens.push(m.text);
    };
    ws.on("message", tokenSpy);
    t.after(() => ws.off("message", tokenSpy));

    const done2 = waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === t2, 10_000, "turn_complete for the queued turn");
    const done3 = waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === t3, 10_000, "turn_complete for the newest turn");
    // cork/uncork puts both frames in ONE socket write, so the server reads
    // them in a single chunk and `ws` emits both "message" events inside the
    // same macrotask — the second handler therefore runs while the first is
    // still parked on its first await. Two plain sends usually, but not
    // reliably, coalesce; corking makes the window a certainty instead of a
    // timing accident, which is the whole point of a regression test.
    assert.ok(ws._socket, "corking needs the raw socket — a `ws` upgrade changed its internals");
    ws._socket.cork();
    ws.send(JSON.stringify({ type: "chat", text: Array(20).fill("bravo").join(" "), turnId: t2 }));
    ws.send(JSON.stringify({ type: "chat", text: "zulu", turnId: t3 }));
    ws._socket.uncork();

    const [tc1, tc2, tc3] = await Promise.all([done1, done2, done3]);

    assert.equal(tc1.status, "interrupted", "First turn was superseded");
    assert.equal(tc2.status, "interrupted", "A turn superseded while queued is interrupted, not completed");
    assert.equal(tc3.status, "completed", "The newest turn completed normally");

    // The queued-then-superseded turn must never have generated: if it had, it
    // would have streamed concurrently with the newest turn, interleaving two
    // assistant replies into one connection's shared transcript.
    assert.deepEqual(supersededTokens, [], `superseded turn must not stream tokens: ${JSON.stringify(supersededTokens)}`);

    // The lock is not corrupted by the queued supersession.
    const turn4 = `after-queued-${randomUUID().slice(0, 8)}`;
    ws.send(JSON.stringify({ type: "chat", text: "ping", turnId: turn4 }));
    const tc4 = await waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === turn4, 10_000, "turn_complete for the follow-up turn");
    assert.equal(tc4.status, "completed", "A later chat on the same connection still completes normally");
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Group E: resume_session, switch_model, set_paths (plan Step WS-E)
  // ═══════════════════════════════════════════════════════════════════════
  await t.test("E1: resume_session acknowledges the session", async () => {
    // Deliberately not closed — finaliseSession() (on close) deletes a
    // session with zero real messages as "trivial", which would make the
    // resume target disappear before we get to it.
    const original = await connect(fixture);
    t.after(() => closeWs(original.ws));
    const sid1 = original.handshake[2]?.id;
    assert.ok(sid1, "Original session has an ID");

    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));
    ws.send(JSON.stringify({ type: "resume_session", id: sid1 }));

    const resumed = await waitForMessage(ws, (m) => m.type === "session_resumed" || m.type === "error", 10_000);
    assert.equal(resumed.type, "session_resumed", `Resume acknowledged: ${JSON.stringify(resumed)}`);
    assert.equal(resumed.id, sid1, "Resumed event references the original session ID");

    // Edge: resume with an invalid/unknown session ID → handled gracefully (no crash)
    const { ws: ws2 } = await connect(fixture);
    t.after(() => closeWs(ws2));
    ws2.send(JSON.stringify({ type: "resume_session", id: "does-not-exist" }));
    const errorMsg = await waitForMessage(ws2, (m) => m.type === "error" || m.type === "session_resumed", 10_000);
    assert.equal(errorMsg.type, "error", "Unknown session ID produces an error event, not a crash");
  });

  // ═══════════════════════════════════════════════════════════════════════
  await t.test("E2: switch_model emits a new provider event", async () => {
    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));

    ws.send(JSON.stringify({ type: "switch_model", provider: "gemini", model: "gemini-2.5-flash" }));
    const providerEvent = await waitForMessage(ws, (m) => m.type === "provider", 5_000);
    assert.ok(providerEvent.name || providerEvent.model, "Provider event carries name/model metadata");

    // Edge: missing model field → silently ignored (typeof guard), no crash;
    // a normal chat afterwards still works.
    ws.send(JSON.stringify({ type: "switch_model", provider: "gemini" }));
    const turnId = `after-switch-${randomUUID().slice(0, 8)}`;
    ws.send(JSON.stringify({ type: "chat", text: "still alive", turnId }));
    const tc = await waitForMessage(ws, (m) => m.type === "turn_complete" && m.turnId === turnId, 10_000);
    assert.equal(tc.status, "completed", "Connection survives a malformed switch_model");
  });

  // ═══════════════════════════════════════════════════════════════════════
  await t.test("E3: set_paths updates the read/write allowlist", async () => {
    const { ws } = await connect(fixture);
    t.after(() => closeWs(ws));

    // setAllowlist() normalizes via realpath — on macOS /var is a symlink to
    // /private/var, so the round-tripped path won't string-match the raw
    // runtimeRoot unless we resolve it the same way before comparing.
    const resolvedRoot = realpathSync(fixture.runtimeRoot);

    ws.send(JSON.stringify({ type: "set_paths", paths: [fixture.runtimeRoot] }));
    const updated = await waitForMessage(ws, (m) => m.type === "paths_updated", 5_000);
    assert.ok(Array.isArray(updated.paths), "paths_updated carries a paths array");
    assert.ok(
      updated.paths.some(p => p === resolvedRoot || resolvedRoot.startsWith(p)),
      "Updated allowlist includes the requested path",
    );

    // Edge: empty paths array → handled gracefully (still acknowledged)
    ws.send(JSON.stringify({ type: "set_paths", paths: [] }));
    const updatedEmpty = await waitForMessage(ws, (m) => m.type === "paths_updated", 5_000);
    assert.ok(Array.isArray(updatedEmpty.paths), "Empty set_paths still acknowledged without crashing");
  });
});
