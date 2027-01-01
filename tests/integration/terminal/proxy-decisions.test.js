// Proxy mode's confirmation and interrupt flows, over a real socket (#539, P1).
//
// `tests/integration/terminal/proxy.test.js` covered exactly one pure function
// (proxyModelVar). There was no test that ran the proxy's message router or its
// command dispatcher at all, which is how a whole interaction generation went
// missing without anything going red.
//
// This drives the real runProxy() against a stub WebSocket server: not Aperio,
// just something that speaks the handful of frames the flow needs. So there is
// no agent, no provider, no database, no port of ours to collide with (the stub
// binds 0 and reports what it got), and nothing to clean up but the server.
//
// What is asserted is the half the terminal owns: that a proposal is shown with
// its tool and target, that the decision leaves as the frame the server's
// handler accepts, that a reconnect's restored interrupts are listed and
// decidable, and that /discuss refuses to claim a round table the server says
// it cannot run.

import "#require-box";
import { describe, test, before, after, mock } from "node:test";
import dns from "node:dns";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { WebSocketServer } from "ws";

const plain = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

let wss, port, serverSocket, root, prevPrefs, prevProvider, prevModel, proxyHandle;
let runProxy, stopSpinner, state;
let stdin;

let captured = [];
/** Frames the stub server received from the proxy. */
let received = [];

const output = () => plain(captured.join(""));

/**
 * Start reading output from here on.
 *
 * Asserting against the cumulative buffer is a trap: "awaiting your decision: 2" from
 * an earlier test satisfies a later wait instantly, and the test then races the
 * loop it was supposed to be waiting for. Every wait below reads a window that
 * starts when the step does.
 */
function watch() {
  const from = captured.length;
  return () => plain(captured.slice(from).join(""));
}

/** Push a frame at the proxy as the server would. */
function serverSend(obj) {
  serverSocket.send(JSON.stringify(obj));
}

/** Wait until `check` holds, or fail with what was actually seen. */
async function until(check, what, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}.\nOutput:\n${output()}\nFrames: ${JSON.stringify(received)}`);
}

/** Type one line and wait for the loop to react. See standalone-loop.test.js. */
async function type(line, expect, timeoutMs = 5000) {
  const before = captured.length;
  stdin.write(`${line}\n`);
  const seen = () => plain(captured.slice(before).join(""));
  await until(
    () => (expect instanceof RegExp ? expect.test(seen()) : seen().includes(expect)),
    `${expect} after "${line}"`,
    timeoutMs,
  );
  return seen();
}

/** Wait for `expect` to appear in a window opened by watch(). */
async function waitFor(seen, expect, what, timeoutMs = 5000) {
  await until(
    () => (expect instanceof RegExp ? expect.test(seen()) : seen().includes(expect)),
    what ?? String(expect),
    timeoutMs,
  );
  return seen();
}

/** Wait for a frame of this type and return it. */
async function frame(type_, timeoutMs = 5000) {
  await until(() => received.some(f => f.type === type_), `a ${type_} frame`, timeoutMs);
  return received.find(f => f.type === type_);
}

async function endTurn(text = "") {
  const seen = watch();
  serverSend({ type: "stream_end", text });
  serverSend({ type: "turn_complete", turnId: null, status: "completed" });
  await until(() => seen().includes("You:"), "the prompt after the turn");
}

const PROVIDER_FRAME = {
  type: "provider",
  name: "faketest",
  model: "fake-model",
  roundtableAvailable: false,
  roundtableReason: "no verifier model is configured",
};

before(async () => {
  root = mkdtempSync(join(tmpdir(), "aperio-proxy-decisions-"));

  // Before the import — several modules behind proxy.js read process.env into
  // module-level constants at import time.
  prevPrefs = process.env.APERIO_CLI_PREFS;
  process.env.APERIO_CLI_PREFS = join(root, "cli-prefs.json");
  prevProvider = process.env.AI_PROVIDER;
  prevModel = process.env.ANTHROPIC_MODEL;
  process.env.AI_PROVIDER = "anthropic";
  process.env.ANTHROPIC_MODEL = "fake-model";

  ({ runProxy } = await import("../../../lib/terminal/proxy.js"));
  ({ stopSpinner } = await import("../../../lib/utils/chat-utils.js"));
  ({ state } = await import("../../../lib/terminal/state.js"));

  // Port 0: the OS picks a free one, so this never collides with a running
  // Aperio or another session's test.
  wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise(r => wss.once("listening", r));
  port = wss.address().port;

  const connected = new Promise(resolve => {
    wss.on("connection", ws => {
      serverSocket = ws;
      ws.on("message", data => { received.push(JSON.parse(data.toString())); });
      resolve();
    });
  });

  stdin = new PassThrough();
  const stdout = new Writable({
    write(chunk, _enc, cb) { captured.push(chunk.toString()); cb(); },
  });

  mock.method(dns, "lookup", (_host, options, done) => {
    if (options.all) done(null, [{ address: "127.0.0.1", family: 4 }]);
    else done(null, "127.0.0.1", 4);
  });
  proxyHandle = await runProxy(port, false, { stdin, stdout });
  await connected;
  await frame("init");

  // The connect handshake, in the order wsHandler.js sends it.
  serverSend({ type: "status", text: "connected" });
  serverSend(PROVIDER_FRAME);
  serverSend({ type: "session_created", id: "sess-1" });
  serverSend({ type: "interrupts", interrupts: [] });
  serverSend({ type: "stream_end", text: "hello from the stub" });
  await until(() => output().includes("You:"), "the first prompt");
});

after(() => {
  mock.restoreAll();
  // Without this the client re-dials every 1.5s forever and the process never
  // exits — the suite ran green and then hung the first time round.
  try { proxyHandle?.close(); } catch { /* already closed */ }
  try { stopSpinner?.(); } catch { /* already stopped */ }
  if (state) state.proxySafeSend = null;
  try { stdin?.destroy(); } catch { /* already gone */ }
  try { serverSocket?.terminate(); } catch { /* already gone */ }
  if (wss) wss.close();
  for (const [key, prev] of [
    ["APERIO_CLI_PREFS", prevPrefs], ["AI_PROVIDER", prevProvider], ["ANTHROPIC_MODEL", prevModel],
  ]) {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
  rmSync(root, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════════════
// A live proposal: propose → approve
// ═══════════════════════════════════════════════════════════════════════════════

describe("proxy start", () => {
  test("the prompt stays visible after a greeting that was not streamed", async () => {
    await new Promise(r => setTimeout(r, 250));
    const text = output();
    assert.doesNotMatch(text.slice(text.lastIndexOf("You:")), /working/);
  });
});

describe("proxy confirmations", () => {
  test("nothing is pending after a clean connect", async () => {
    await type("/pending", "nothing is awaiting a decision");
  });

  test("a proposal is shown with its tool, target and token", async () => {
    const seen = watch();
    serverSend({
      type: "action_confirm_pending",
      token: "wr_p1",
      tool: "write_file",
      label: "Write report.md",
      summary: "Target: /tmp/report.md",
      destructive: false,
    });
    await endTurn();
    await waitFor(seen, "confirmation required", "the confirmation banner");
    assert.match(seen(), /tool:\s*write_file/);
    assert.match(seen(), /Write report\.md/);
    assert.match(seen(), /token:\s*wr_p1/);
    assert.doesNotMatch(seen(), /\[event: action_confirm_pending\]/, "the old dead-end must be gone");
  });

  test("/approve sends confirm_action with the token and tool", async () => {
    received = [];
    const seen = watch();
    stdin.write("/approve\n");
    const sent = await frame("confirm_action");
    assert.deepEqual(sent, { type: "confirm_action", token: "wr_p1", tool: "write_file" });

    // The server's reply to that frame, and the receipt it renders.
    serverSend({
      type: "interrupt_decided",
      decision: "approve",
      interrupt: { id: "wr_p1", tool: "write_file" },
      result: "wrote 12 bytes",
    });
    await endTurn("wrote 12 bytes");
    await waitFor(seen, "approved", "the approval receipt");
    assert.match(seen(), /write_file/);
  });

  test("the approved action does not stay pending", async () => {
    const seen = watch();
    stdin.write("/pending\n");
    await waitFor(seen, "nothing is awaiting a decision", "the empty listing");
  });

  test("after /approve the prompt waits for turn_complete, not the first stream_end", async () => {
    const proposed = watch();
    serverSend({
      type: "action_confirm_pending",
      token: "wr_p3", tool: "write_file", label: "Write next.md",
      summary: "Target: /tmp/next.md", destructive: false,
    });
    await endTurn();
    await waitFor(proposed, "wr_p3", "the proposal");

    received = [];
    stdin.write("/approve\n");
    await frame("confirm_action");
    const seen = watch();
    serverSend({ type: "stream_end", text: "wrote 3 bytes" });
    serverSend({ type: "stream_start" });
    serverSend({ type: "token", text: "CONTINUED" });
    serverSend({ type: "stream_end", text: "CONTINUED" });
    await waitFor(seen, "CONTINUED", "the continuation answer");
    await new Promise(r => setTimeout(r, 150));
    assert.doesNotMatch(seen(), /You:/, "no prompt while the continuation turn runs");
    serverSend({ type: "turn_complete", turnId: null, status: "completed" });
    await waitFor(seen, "You:", "the prompt after turn_complete");
  });

  test("/reject on a live proposal runs nothing and sends nothing", async () => {
    const proposed = watch();
    serverSend({
      type: "action_confirm_pending",
      token: "del_p2", tool: "delete_file", label: "Delete old.md",
      summary: "Target: /tmp/old.md", destructive: true,
    });
    await endTurn();
    await waitFor(proposed, "del_p2", "the second proposal");

    received = [];
    const seen = watch();
    stdin.write("/reject\n");
    await waitFor(seen, "rejected", "the rejection");
    assert.match(seen(), /delete_file did not run/);
    // There is no reject_action message: dropping the one-shot token IS the
    // rejection, so the proxy must not invent a frame for it.
    await new Promise(r => setTimeout(r, 150));
    assert.deepEqual(received, [], "rejecting a live proposal sends nothing");

    const empty = watch();
    stdin.write("/pending\n");
    await waitFor(empty, "nothing is awaiting a decision", "the empty listing");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Durable interrupts: the restored-after-connect path
// ═══════════════════════════════════════════════════════════════════════════════

describe("proxy durable interrupts", () => {
  const ROWS = [
    {
      id: "aaaaaaaa-1111-2222-3333-444444444444",
      tool: "write_file", status: "pending",
      allowedDecisions: ["approve", "edit", "reject", "respond"],
      arguments: { path: "/tmp/restored.md", content: "x" },
    },
    {
      id: "bbbbbbbb-1111-2222-3333-444444444444",
      tool: "db_execute", status: "pending",
      allowedDecisions: ["approve", "reject"],
      arguments: { sql: "DELETE FROM memories" },
    },
  ];

  /** Replay the given rows and wait for the proxy to list them. */
  async function replay(rows, expect) {
    const seen = watch();
    serverSend({ type: "interrupts", interrupts: rows });
    await endTurn();
    await waitFor(seen, expect, "the restored list");
    return seen;
  }

  test("a restored interrupts replay is listed with each tool and target", async () => {
    const seen = await replay(ROWS, "actions awaiting your decision: 2");
    assert.match(seen(), /write_file/);
    assert.match(seen(), /\/tmp\/restored\.md/);
    assert.match(seen(), /DELETE FROM memories/);
  });

  test("/approve with two pending refuses rather than guessing which", async () => {
    const seen = watch();
    stdin.write("/approve\n");
    await waitFor(seen, "items awaiting a decision: 2", "the ambiguity refusal");
    assert.match(seen(), /\/approve 1/);
  });

  test("/respond carries the text in interrupt_decision", async () => {
    received = [];
    stdin.write("/respond 1 use the other path\n");
    const sent = await frame("interrupt_decision");
    assert.equal(sent.id, ROWS[0].id);
    assert.equal(sent.decision, "respond");
    assert.equal(sent.response, "use the other path");
    await endTurn("Response recorded. Nothing was executed.");
  });

  test("/edit sends the parsed arguments", async () => {
    await replay(ROWS, "actions awaiting your decision: 2");
    received = [];
    stdin.write('/edit 1 {"path":"/tmp/elsewhere.md"}\n');
    const sent = await frame("interrupt_decision");
    assert.equal(sent.decision, "edit");
    assert.deepEqual(sent.editedArguments, { path: "/tmp/elsewhere.md" });
    await endTurn("Done.");
  });

  test("/edit is refused on a row that does not allow it", async () => {
    await replay([ROWS[1]], "actions awaiting your decision: 1");
    received = [];
    const seen = watch();
    stdin.write('/edit {"sql":"SELECT 1"}\n');
    await waitFor(seen, "does not accept", "the refusal");
    assert.match(seen(), /db_execute/);
    await new Promise(r => setTimeout(r, 150));
    assert.deepEqual(received, [], "a refused decision must not reach the server");
  });

  test("/reject on a durable row goes through interrupt_decision", async () => {
    received = [];
    stdin.write("/reject 1\n");
    const sent = await frame("interrupt_decision");
    assert.equal(sent.id, ROWS[1].id);
    assert.equal(sent.decision, "reject");
    await endTurn("Action rejected. Nothing was executed.");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// /discuss may not claim a round table the server cannot run
// ═══════════════════════════════════════════════════════════════════════════════

describe("proxy /discuss capability", () => {
  test("/discuss on is refused with the server's own reason", async () => {
    const seen = watch();
    stdin.write("/discuss on\n");
    await waitFor(seen, "round table is unavailable", "the refusal");
    assert.match(seen(), /no verifier model is configured/);
    assert.doesNotMatch(seen(), /discuss mode: on/);
  });

  test("a refused /discuss does not flag the next chat as a round table", async () => {
    received = [];
    stdin.write("just a normal question\n");
    const sent = await frame("chat");
    assert.equal(sent.roundtable, undefined, "the turn must not claim a round table");
    await endTurn("ok");
  });

  test("/discuss on is accepted once the server says it is available", async () => {
    const available = watch();
    serverSend({ ...PROVIDER_FRAME, roundtableAvailable: true, roundtableReason: null });
    // `provider` prints nothing when the capability is gained, so there is no
    // output to wait on — give the frame a tick to be processed.
    await new Promise(r => setTimeout(r, 100));
    available;
    const seen = watch();
    stdin.write("/discuss on\n");
    await waitFor(seen, "discuss mode: on", "the enabled notice");
    assert.doesNotMatch(seen(), /unavailable/);
  });

  test("the next chat then carries the round-table flag", async () => {
    received = [];
    stdin.write("deliberate on this\n");
    const sent = await frame("chat");
    assert.equal(sent.roundtable, true);
    await endTurn("ok");
  });

  test("losing the capability mid-session turns the mode off with the reason", async () => {
    const seen = watch();
    serverSend(PROVIDER_FRAME);
    await waitFor(seen, "no verifier model is configured", "the auto-off notice");
    received = [];
    stdin.write("another question\n");
    const sent = await frame("chat");
    assert.equal(sent.roundtable, undefined, "a mode the server dropped must not ride along");
    await endTurn("ok");
  });
});

describe("proxy /save-workflow", () => {
  test("sends the last suggested steps to the server and shows the saved receipt", async () => {
    const suggested = watch();
    serverSend({
      type: "workflow_suggestion",
      tools: [{ name: "write_file", summary: "todo.md" }, { name: "write_file", summary: "todo.md" }],
      names: ["write_file"],
      steps: ["write_file todo.md", "read_file todo.md", "write_file todo.md"],
      request: "Write todo.md with 3 lines, then add a 4th line.",
    });
    await endTurn();
    await waitFor(suggested, "/save-workflow <name>", "the save hint");

    received = [];
    const seen = watch();
    stdin.write("/save-workflow add-notes\n");
    const sent = await frame("save_workflow");
    assert.equal(sent.title, "add-notes");
    assert.deepEqual(sent.steps, ["write_file todo.md", "read_file todo.md", "write_file todo.md"]);
    assert.equal(sent.request, "Write todo.md with 3 lines, then add a 4th line.");

    serverSend({ type: "workflow_saved", title: "add-notes", steps: sent.steps });
    await waitFor(seen, 'saved workflow "add-notes"', "the saved receipt");
  });
});

describe("proxy /summarize", () => {
  async function offer() {
    const seen = watch();
    serverSend({ type: "context_summarized", ok: true });
    await waitFor(seen, /Keep the summary in memory\?[\s\S]*You:/, "the question");
    received = [];
  }

  test("y asks the server to save the summary and shows the result", async () => {
    await offer();
    const seen = watch();
    stdin.write("y\n");
    assert.deepEqual(await frame("save_summary"), { type: "save_summary", accepted: true });
    serverSend({ type: "summary_saved", ok: true });
    await waitFor(seen, /is saved to memory[\s\S]*You:/, "the receipt");
  });

  test("n tells the server to forget the summary", async () => {
    await offer();
    const seen = watch();
    stdin.write("n\n");
    assert.deepEqual(await frame("save_summary"), { type: "save_summary", accepted: false });
    await waitFor(seen, /was not saved to memory[\s\S]*You:/, "the notice");
  });

  test("any other line saves nothing and is sent as a message", async () => {
    await offer();
    stdin.write("go on with the plan\n");
    assert.equal((await frame("chat")).text, "go on with the plan");
    assert.equal(received.some(f => f.type === "save_summary"), false);
    await endTurn("ok");
  });
});
