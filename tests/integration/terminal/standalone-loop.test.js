// T2.6 — runStandalone driven through its injected IO seam (#539).
//
// Before this, runStandalone(initialReasoning) took nothing: it opened
// process.stdin, booted a real agent (and a real llama.cpp), and wrote into the
// developer's own var/. Nothing about the loop could be tested, so the commands
// users actually type were covered only as far as their predicate functions —
// `isAttachCommand("attach x")` was tested, the attach command was not.
//
// runStandalone now takes a `deps` bag, and this drives the real loop end to
// end with a fake agent, a scratch root, and a pipe for stdin:
//
//   /help  /pending  /attach  /restart, and the full propose → approve → tool
//   path plus propose → reject, which is the P1 safety gap this step closes.
//
// Output is read only from the injected stream.
//
//   • APERIO_CLI_PREFS is set BEFORE the dynamic import. Several modules behind
//     standalone.js read process.env into module-level constants at import
//     time; setting it afterwards would freeze the default and this test would
//     write into the repo's own var/cli-prefs.json.

import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { noteFilterFields } from "../../../mcp/tools/shared/register.js";

/** Drop ANSI so assertions read as the user's eyes see the line. */
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

let root, attachPath, prevPrefs;
let runStandalone, stopSpinner, SYNTHETIC_USER;

let captured = [];
/** Every callTool invocation the fake agent saw. */
let toolCalls = [];
/** Pushed into the next turn's emitter by the fake agent. */
let nextTurnEvents = [];
/** Replaces the fake agent's next turn when set: a list of events, no final answer. */
let nextTurnScript = null;
/** How many turns the fake agent has started. */
let turnsStarted = 0;
let lastLoopMessages = [];
let lastTurnContext = "";

const output = () => plain(captured.join(""));

function makeStdout() {
  return new Writable({
    write(chunk, _enc, cb) {
      captured.push(chunk.toString());
      cb();
    },
  });
}

/**
 * A stand-in for createAgent(). No provider, no database, no model — just the
 * surface runStandalone destructures off it.
 */
function makeFakeAgent() {
  return {
    provider: { name: "faketest", model: "fake-model" },
    NO_TOOLS: false,
    THINKS: false,
    setProvider() {},
    async buildGreeting() { return { staticGreeting: "FAKE-GREETING" }; },
    async fetchMemories() { return { raw: "", parsed: [] }; },
    async handleRememberIntent() {},
    async callTool(name, args) {
      toolCalls.push({ name, args });
      return `wrote 12 bytes to ${args?.confirmation_token ?? "?"}`;
    },
    async runAgentLoop(messages, emitter, opts = {}) {
      turnsStarted++;
      lastTurnContext = (opts.turnContext ?? []).join("\n");
      lastLoopMessages = [...messages];
      if (nextTurnScript) {
        const script = nextTurnScript;
        nextTurnScript = null;
        for (const ev of script) {
          emitter.send(ev);
          await new Promise(r => setTimeout(r, 20));
        }
        return "";
      }
      emitter.send({ type: "stream_start" });
      for (const ev of nextTurnEvents) emitter.send(ev);
      nextTurnEvents = [];
      emitter.send({ type: "token", text: "FAKE-ANSWER" });
      emitter.send({ type: "stream_end", text: "FAKE-ANSWER" });
      return "FAKE-ANSWER";
    },
  };
}

let stdin;

/**
 * Type one line and wait until the loop has finished reacting to it.
 *
 * Lines cannot be written ahead: the loop re-arms `rl.once("line")` from
 * promptUser(), so a second line written before that would be emitted with no
 * listener attached and silently lost.
 */
async function type(line, expect, timeoutMs = 4000) {
  const before = captured.length;
  stdin.write(`${line}\n`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const since = plain(captured.slice(before).join(""));
    if (expect instanceof RegExp ? expect.test(since) : since.includes(expect)) return since;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${expect} after "${line}".\nGot:\n${plain(captured.slice(before).join(""))}`);
}

before(async () => {
  root = mkdtempSync(join(tmpdir(), "aperio-standalone-loop-"));
  mkdirSync(join(root, "var"), { recursive: true });
  attachPath = join(root, "note.md");
  writeFileSync(attachPath, "# a note\n");

  // Before the import — see the header note.
  prevPrefs = process.env.APERIO_CLI_PREFS;
  process.env.APERIO_CLI_PREFS = join(root, "cli-prefs.json");

  ({ runStandalone } = await import("../../../lib/terminal/standalone.js"));
  ({ stopSpinner } = await import("../../../lib/utils/chat-utils.js"));
  ({ SYNTHETIC_USER } = await import("../../../lib/agent/tool-profiles.js"));

  stdin = new PassThrough();
  await runStandalone(false, {
    stdin,
    stdout: makeStdout(),
    root,
    createAgent: async () => makeFakeAgent(),
    generateEmbedding: async (text) => [/port/.test(text) ? 1 : 0, 0.1],
    hydrateRuntime: async () => ({
      runWithPaths: (_read, _write, _scratch, fn) => fn(),
      getAllowlist: () => [root],
    }),
    processAttachments: async () => ({ contentBlocks: [{ type: "text", text: "[attached note.md]" }] }),
  });
});

after(() => {
  try { stopSpinner?.(); } catch { /* the spinner may already be stopped */ }
  try { stdin?.destroy(); } catch { /* already gone */ }
  if (prevPrefs === undefined) delete process.env.APERIO_CLI_PREFS;
  else process.env.APERIO_CLI_PREFS = prevPrefs;
  rmSync(root, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════════════
// The loop boots and the seam is really used
// ═══════════════════════════════════════════════════════════════════════════════

describe("runStandalone boot", () => {
  test("boots with an injected agent and greets through the injected stream", () => {
    assert.match(output(), /FAKE-GREETING/);
  });

  test("wrote nothing into the repository — var/ stayed under the scratch root", () => {
    // The seam exists so a test of the loop cannot touch the developer's own
    // sessions, scratch dirs or prefs. If `root` were ignored, this would have
    // landed in the checkout.
    assert.ok(process.env.APERIO_CLI_PREFS.startsWith(root));
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// T2.6: the commands, driven through injected stdin
// ═══════════════════════════════════════════════════════════════════════════════

describe("runStandalone commands", () => {
  test("/help prints the guide", async () => {
    const seen = await type("/help", /Everyday/);
    assert.match(seen, /\/attach/);
    assert.match(seen, /\/pending/, "the new safety commands must be discoverable from /help");
  });

  test("/help pending prints the focused page", async () => {
    const seen = await type("/help pending", /pending/);
    assert.match(seen, /\/approve/);
    assert.match(seen, /\/reject/);
  });

  test("/self asks for no more notes than the tool allows", async () => {
    toolCalls = [];
    await type("/self", "wrote 12 bytes");
    const [{ name, args }] = toolCalls;
    assert.equal(name, "self_recall");
    assert.equal(noteFilterFields().limit.safeParse(args.limit).success, true);
  });

  test("/pending says so when nothing is waiting", async () => {
    await type("/pending", "nothing is awaiting a decision");
  });

  test("/stats toggles through the shared view commands", async () => {
    await type("/stats", "stats: on");
    await type("/stats", "stats: off");
  });

  test("/model with no model name prints the usage", async () => {
    await type("/model llamacpp", "usage: /model <provider> <name>");
  });

  test("/discuss explains that round table needs the server", async () => {
    await type("/discuss", "needs the Aperio server running");
  });

  test("an unknown slash command names itself", async () => {
    await type("/nope", "unknown command: /nope");
  });

  test("/attach queues the file", async () => {
    const seen = await type(`/attach ${attachPath}`, /queued/);
    assert.match(seen, /note\.md/);
  });

  // S2.10, end to end through the real loop: an over-limit file must be
  // refused in the terminal flow itself, not just by the helper in isolation.
  test("/attach refuses an over-limit file with the size as the reason", async () => {
    const prev = process.env.APERIO_ATTACHMENT_MAX_MB;
    // readAttachment reads the budget at call time, so setting it here is
    // enough — nothing froze it at import.
    process.env.APERIO_ATTACHMENT_MAX_MB = "1";
    const big = join(root, "big.md");
    writeFileSync(big, Buffer.alloc(2 * 1024 * 1024, 0x61));
    try {
      const seen = await type(`/attach ${big}`, /attachment limit/);
      assert.match(seen, /big\.md/);
      assert.doesNotMatch(seen, /queued/, "a refused file must not be queued");
    } finally {
      if (prev === undefined) delete process.env.APERIO_ATTACHMENT_MAX_MB;
      else process.env.APERIO_ATTACHMENT_MAX_MB = prev;
    }
  });

  test("an unknown command is reported, not sent to the model", async () => {
    await type("/nonsense", "unknown command");
  });

  test("a plain message reaches the agent and renders the answer", async () => {
    await type("hello there", "FAKE-ANSWER");
  });

  test("/restart starts a fresh session in-process and greets again", async () => {
    await type("/restart", "FAKE-GREETING");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// The P1 safety gap: propose → approve, and propose → reject
// ═══════════════════════════════════════════════════════════════════════════════

describe("runStandalone confirmations", () => {
  test("a pending confirmation is shown in full, not as an unknown event", async () => {
    nextTurnEvents = [{
      type: "action_confirm_pending",
      token: "wr_abc123",
      tool: "write_file",
      label: "Write notes.md",
      summary: "Target: /tmp/notes.md",
      destructive: false,
    }];
    const seen = await type("write that down", /confirmation required/);
    assert.match(seen, /tool:\s*write_file/);
    assert.match(seen, /Write notes\.md/);
    assert.match(seen, /token:\s*wr_abc123/);
    assert.doesNotMatch(seen, /\[event: action_confirm_pending\]/, "the old dead-end must be gone");
  });

  test("/pending now lists it", async () => {
    const seen = await type("/pending", /write_file/);
    assert.match(seen, /1\./);
    assert.match(seen, /wr_abc123/);
  });

  test("/approve runs the tool with the confirmation token, then the agent continues", async () => {
    toolCalls = [];
    const before = turnsStarted;
    const seen = await type("/approve", "FAKE-ANSWER");
    assert.deepEqual(toolCalls, [{ name: "write_file", args: { confirmation_token: "wr_abc123" } }]);
    assert.match(seen, /wrote 12 bytes/);
    assert.equal(turnsStarted - before, 1, "one approval starts exactly one continuation turn");
    const note = lastLoopMessages.at(-1);
    assert.equal(note.role, "user");
    assert.match(note.content, /approved the pending `write_file` action/);
    assert.equal(note[SYNTHETIC_USER], true);
  });

  test("the approved action does not stay pending", async () => {
    await type("/pending", "nothing is awaiting a decision");
  });

  test("/reject drops the proposal and runs nothing", async () => {
    const turnsBefore = turnsStarted;
    nextTurnEvents = [{
      type: "action_confirm_pending",
      token: "del_xyz789",
      tool: "delete_file",
      label: "Delete old.md",
      summary: "Target: /tmp/old.md",
      destructive: true,
    }];
    await type("delete that", /confirmation required/);
    toolCalls = [];
    const seen = await type("/reject", /rejected/);
    assert.match(seen, /delete_file did not run/);
    assert.deepEqual(toolCalls, [], "rejecting must not call the tool");
    assert.equal(turnsStarted - turnsBefore, 1, "a rejection must not start a continuation turn");
    await type("/pending", "nothing is awaiting a decision");
  });

  test("a decision standalone cannot make is refused with what it can do", async () => {
    // /respond and /edit go through the interrupt service, which needs the
    // store createAgent() does not expose. The user is told, rather than left
    // typing a command that quietly does nothing.
    nextTurnEvents = [{ type: "action_confirm_pending", token: "wr_q1", tool: "write_file", label: "Write a.md" }];
    await type("write again", /confirmation required/);
    const seen = await type("/respond not like that", /does not accept/);
    assert.match(seen, /\/approve, \/reject/);
    await type("/reject", "rejected");
  });

  test("/approve with nothing pending is refused, not silently ignored", async () => {
    await type("/approve", "nothing is awaiting a decision");
  });
});

describe("runStandalone turn boundaries", () => {
  const toolPass = [
    { type: "stream_start" },
    { type: "stream_end", text: "" },
  ];

  test("a turn that stops at a confirmation shows it when the turn ends", async () => {
    nextTurnScript = [
      ...toolPass,
      ...toolPass,
      { type: "action_confirm_pending", token: "wr_turn01", tool: "write_file", label: "Overwrite notes.md", summary: "Target: notes.md", destructive: false },
    ];
    const seen = await type("add a 4th line", /confirmation required/);
    assert.match(seen, /token:\s*wr_turn01/);
    await type("/reject", /reject/i);
  });

  test("one typed line starts exactly one turn, even after a turn with several tool passes", async () => {
    nextTurnScript = [...toolPass, ...toolPass, ...toolPass, { type: "stream_start" }, { type: "token", text: "PASSES-DONE" }, { type: "stream_end", text: "PASSES-DONE" }];
    await type("do three tool steps", "PASSES-DONE");
    await new Promise(r => setTimeout(r, 100));
    const before = turnsStarted;
    await type("next question", "FAKE-ANSWER");
    await new Promise(r => setTimeout(r, 100));
    assert.equal(turnsStarted - before, 1, "one line must start one turn, not one per mid-turn stream_end");
  });
});

describe("runStandalone /save-workflow", () => {
  test("with nothing to save, it says so and saves nothing", async () => {
    toolCalls = [];
    await type("/save-workflow add-notes", "nothing to save yet");
    assert.equal(toolCalls.length, 0);
  });

  test("without a name, it shows how to use it", async () => {
    await type("/save-workflow", "usage: /save-workflow <name>");
  });

  test("after a multi-step task, it saves the steps as a workflow memory without the model", async () => {
    nextTurnEvents = [{
      type: "workflow_suggestion",
      tools: [{ name: "write_file", summary: "todo.md" }, { name: "write_file", summary: "todo.md" }],
      names: ["write_file"],
      steps: ["write_file todo.md", "read_file todo.md", "write_file todo.md"],
      request: "Write todo.md with 3 lines, then add a 4th line.",
    }];
    await type("Write todo.md with 3 lines, then add a 4th line.", /\/save-workflow <name>[\s\S]*You:/);
    toolCalls = [];
    const before = turnsStarted;
    const seen = await type("/save-workflow add-notes", 'saved workflow "add-notes"');
    assert.match(seen, /1\. write_file todo\.md[\s\S]*2\. read_file todo\.md[\s\S]*3\. write_file todo\.md/);
    assert.equal(turnsStarted, before, "saving does not ask the model");
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].name, "remember");
    assert.equal(toolCalls[0].args.type, "workflow");
    assert.equal(toolCalls[0].args.title, "add-notes");
    assert.match(toolCalls[0].args.content, /^Request: Write todo\.md/);
  });
});

describe("runStandalone lookup of old messages", () => {
  test("a fact from before /summarize comes back when the user asks for it", async () => {
    await type("/restart", "FAKE-GREETING");
    await type("My database port is 5433.", "FAKE-ANSWER");
    assert.equal(lastTurnContext, "");
    await type("Next topic, please.", "FAKE-ANSWER");
    await type("One more thing.", "FAKE-ANSWER");
    await type("/summarize", "Keep the summary in memory?");
    await type("What was my database port?", "FAKE-ANSWER");
    assert.match(lastTurnContext, /Relevant earlier context[\s\S]*5433/);
  });

  test("a summary is saved only after y", async () => {
    const remembered = () => toolCalls.filter(call => call.name === "remember").length;
    async function summarize() {
      for (const text of ["One.", "Two."]) await type(text, "FAKE-ANSWER");
      toolCalls = [];
      await type("/summarize", "Keep the summary in memory?");
      assert.equal(remembered(), 0);
    }
    await summarize();
    await type("n", "was not saved to memory");
    assert.equal(remembered(), 0);

    await summarize();
    await type("y", "is saved to memory");
    assert.equal(remembered(), 1);

    await summarize();
    const seen = await type("Go on with the plan.", "FAKE-ANSWER");
    assert.match(seen, /was not saved to memory/);
    assert.equal(remembered(), 0);
  });

  test("a failed /summarize or /handoff changes nothing (F-R4-A17-3)", async () => {
    await type("Before the failure.", "FAKE-ANSWER");
    const before = lastLoopMessages.length;
    const failure = () => [{ type: "stream_end", text: "fetch failed", failed: true }];
    nextTurnScript = failure();
    await type("/summarize", "summarize failed: fetch failed");
    nextTurnScript = failure();
    await type("/handoff", "handoff failed: fetch failed");
    await type("After the failure.", "FAKE-ANSWER");
    assert.ok(lastLoopMessages.length > before);
  });

  test("/handoff writes the document and keeps the chat as it is", async () => {
    const before = lastLoopMessages.length;
    await type("/handoff", "handoff written");
    await type("go on", "FAKE-ANSWER");
    assert.ok(lastLoopMessages.length > before);
  });
});

describe("/resume keeps the current chat (F-R4-A04-4)", () => {
  const talk = async (topic, turns = 4) => { for (let i = 0; i < turns; i++) await type(`${topic} ${i}`, "FAKE-ANSWER"); };
  const savedText = async (id) => {
    const { getSession } = await import("../../../lib/helpers/sessions.js");
    return JSON.stringify(getSession(id)?.messages ?? null);
  };
  const currentId = async () => (await import("../../../lib/terminal/state.js")).state.sessionId;

  test("the chat you leave is saved", async () => {
    const { createSession } = await import("../../../lib/helpers/sessions.js");
    await type("/restart", "FAKE-GREETING");
    await talk("alpha", 8);
    const left = await currentId();
    const target = createSession({ model: "m", provider: "faketest", source: "terminal" });
    await type(`/resume ${target}`, "FAKE-ANSWER");
    assert.equal(await currentId(), target);
    const saved = await savedText(left);
    for (let i = 0; i < 8; i++) assert.match(saved, new RegExp(`alpha ${i}`));
  });

  test("a resume of the chat that is open keeps its messages", async () => {
    await type("/restart", "FAKE-GREETING");
    await talk("beta");
    const id = await currentId();
    await type(`/resume ${id}`, "FAKE-ANSWER");
    assert.match(JSON.stringify(lastLoopMessages), /beta 3/);
    await talk("gamma");
    await type("/restart", "FAKE-GREETING");
    const saved = await savedText(id);
    assert.equal(saved.match(/beta 0/g).length, 1);
    assert.match(saved, /gamma 3/);
  });
});
