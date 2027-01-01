import "#require-box";
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { EventEmitter } from "events";
import { createAgentScheduler, loadJobs } from "../../../lib/workers/agent-scheduler.js";
import { sandboxAskTrailer } from "../../../lib/helpers/sandboxAsk.js";

const INITIAL_DELAY = 30_000;
const drain = () => new Promise(resolve => setImmediate(resolve));

const stepsJob = (id = "job-a", everyMs = 60_000) => ({
  id,
  enabled: true,
  trigger: { kind: "interval", everyMs },
  steps: [
    { tool: "backfill_embeddings", input: {} },
    { tool: "deduplicate_memories", input: { dry_run: true } },
  ],
});

describe("agent-scheduler", () => {
  let prevEnv;
  beforeEach(() => { prevEnv = process.env.APERIO_AGENT_JOBS; });
  afterEach(() => {
    if (prevEnv === undefined) delete process.env.APERIO_AGENT_JOBS;
    else process.env.APERIO_AGENT_JOBS = prevEnv;
  });

  describe("loadJobs", () => {
    let dir;
    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "aperio-jobs-")); });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    test("returns [] when the file is missing", () => {
      assert.deepStrictEqual(loadJobs(join(dir, "nope.json")), []);
    });

    test("parses a { jobs: [...] } document", () => {
      const p = join(dir, "jobs.json");
      writeFileSync(p, JSON.stringify({ jobs: [stepsJob()] }));
      assert.strictEqual(loadJobs(p).length, 1);
      assert.strictEqual(loadJobs(p)[0].id, "job-a");
    });

    test("parses a bare [...] array", () => {
      const p = join(dir, "jobs.json");
      writeFileSync(p, JSON.stringify([stepsJob("x"), stepsJob("y")]));
      assert.strictEqual(loadJobs(p).length, 2);
    });

    test("returns [] on malformed JSON", () => {
      const p = join(dir, "jobs.json");
      writeFileSync(p, "{ not json");
      assert.deepStrictEqual(loadJobs(p), []);
    });
  });

  describe("runJob (steps mode)", () => {
    test("runs each step in order via callTool", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const calls = [];
      const sched = createAgentScheduler({
        callTool: async (name, input) => { calls.push({ name, input }); return "ok"; },
        jobs: [],
      });

      const res = await sched.runJob(stepsJob());
      sched.stop();

      assert.strictEqual(res.verdict, "ok");
      assert.deepStrictEqual(calls.map(c => c.name), ["backfill_embeddings", "deduplicate_memories"]);
      assert.deepStrictEqual(calls[1].input, { dry_run: true });
    });

    test("captures an error and keeps partial results", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const sched = createAgentScheduler({
        callTool: async (name) => {
          if (name === "deduplicate_memories") throw new Error("boom");
          return "ok";
        },
        jobs: [],
      });

      const res = await sched.runJob(stepsJob());
      sched.stop();

      assert.strictEqual(res.verdict, "error");
      assert.strictEqual(res.error, "boom");
      assert.strictEqual(res.entries.length, 1); // first step landed before the throw
    });

    test("skips a job with no steps", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      let called = false;
      const sched = createAgentScheduler({ callTool: async () => { called = true; }, jobs: [] });

      const res = await sched.runJob({ id: "empty", steps: [] });
      sched.stop();

      assert.strictEqual(res, null);
      assert.strictEqual(called, false);
    });

    test("single-flight: a second concurrent run of the same job is skipped", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      let release;
      const gate = new Promise(r => (release = r));
      let starts = 0;
      const sched = createAgentScheduler({
        callTool: async () => { starts++; await gate; return "ok"; },
        jobs: [],
      });

      const job = stepsJob();
      const first  = sched.runJob(job);     // enters, blocks on gate
      await drain();
      const second = await sched.runJob(job); // should be skipped while first is in flight

      assert.strictEqual(second, null);
      release();
      const firstRes = await first;
      sched.stop();

      assert.strictEqual(firstRes.verdict, "ok");
      assert.strictEqual(starts, 2); // 2 steps of the first run only; second never started
    });
  });

  describe("run recording (Phase 4)", () => {
    test("records an ok run with mode, trigger, tools and duration", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const recorded = [];
      const sched = createAgentScheduler({
        callTool: async () => "ok",
        recordRun: async (run) => { recorded.push(run); },
        jobs: [],
      });

      await sched.runJob(stepsJob("rec-ok"), { kind: "manual" });
      sched.stop();

      assert.strictEqual(recorded.length, 1);
      const run = recorded[0];
      assert.strictEqual(run.jobId, "rec-ok");
      assert.strictEqual(run.verdict, "ok");
      assert.strictEqual(run.mode, "steps");
      assert.strictEqual(run.trigger, "manual");
      assert.ok(typeof run.startedAt === "string" && run.startedAt.endsWith("Z"));
      assert.ok(Number.isFinite(run.durationMs));
    });

    test("records an error run carrying the message", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const recorded = [];
      const sched = createAgentScheduler({
        callTool: async () => { throw new Error("boom"); },
        recordRun: async (run) => { recorded.push(run); },
        jobs: [],
      });

      await sched.runJob(stepsJob("rec-err"));
      sched.stop();

      assert.strictEqual(recorded.length, 1);
      assert.strictEqual(recorded[0].verdict, "error");
      assert.strictEqual(recorded[0].error, "boom");
    });

    test("a throwing recordRun never fails the job", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const sched = createAgentScheduler({
        callTool: async () => "ok",
        recordRun: async () => { throw new Error("db down"); },
        jobs: [],
      });

      const res = await sched.runJob(stepsJob("rec-throws"));
      sched.stop();

      assert.strictEqual(res.verdict, "ok");
    });
  });

  describe("job-done notify (Phase 5)", () => {
    test("notifies on a background (interval) run with verdict + duration", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const notes = [];
      const sched = createAgentScheduler({
        callTool: async () => "ok",
        notify: (p) => { notes.push(p); },
        jobs: [],
      });

      await sched.runJob(stepsJob("notify-ok"), { kind: "interval" });
      sched.stop();

      assert.strictEqual(notes.length, 1);
      assert.strictEqual(notes[0].jobId, "notify-ok");
      assert.strictEqual(notes[0].verdict, "ok");
      assert.strictEqual(notes[0].trigger, "interval");
      assert.ok(Number.isFinite(notes[0].durationMs));
    });

    test("notifies on an error run with the message", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const notes = [];
      const sched = createAgentScheduler({
        callTool: async () => { throw new Error("boom"); },
        notify: (p) => { notes.push(p); },
        jobs: [],
      });

      await sched.runJob(stepsJob("notify-err"), { kind: "interval" });
      sched.stop();

      assert.strictEqual(notes.length, 1);
      assert.strictEqual(notes[0].verdict, "error");
      assert.strictEqual(notes[0].error, "boom");
    });

    test("notifies for manual run-now too (long jobs surface a banner)", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const notes = [];
      const sched = createAgentScheduler({
        callTool: async () => "ok",
        notify: (p) => { notes.push(p); },
        jobs: [],
      });

      await sched.runJob(stepsJob("notify-manual"), { kind: "manual" });
      sched.stop();

      assert.strictEqual(notes.length, 1);
      assert.strictEqual(notes[0].trigger, "manual");
    });

    test("a throwing notify never fails the job", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const sched = createAgentScheduler({
        callTool: async () => "ok",
        notify: () => { throw new Error("ws gone"); },
        jobs: [],
      });

      const res = await sched.runJob(stepsJob("notify-throws"), { kind: "interval" });
      sched.stop();

      assert.strictEqual(res.verdict, "ok");
    });

    test("a freeform run reports the answering model in record + notify", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const recorded = [];
      const notes = [];
      const createAgent = async () => ({
        provider: { name: "llamacpp", model: "qwen3:8b" },
        runAgentLoop: async () => "triaged",
      });
      const sched = createAgentScheduler({
        callTool: async () => "",
        createAgent,
        recordRun: async (r) => { recorded.push(r); },
        notify: (p) => { notes.push(p); },
        jobs: [],
      });

      await sched.runJob({ id: "triage", prompt: "triage issues" }, { kind: "interval" });
      sched.stop();

      assert.strictEqual(recorded[0].model, "qwen3:8b");
      assert.strictEqual(notes[0].model, "qwen3:8b");
    });

    test("records aggregate offload metadata without artifact content", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const recorded = [];
      const createAgent = async () => ({
        provider: { name: "llamacpp", model: "qwen3:8b" },
        runAgentLoop: async (_messages, emitter) => {
          emitter.send({ type: "tool_result_offloaded", artifactId: "a-1", byteCount: 1200 });
          emitter.send({ type: "tool_result_offloaded", artifactId: "a-2", byteCount: 300 });
          return "done";
        },
      });
      const sched = createAgentScheduler({
        callTool: async () => "",
        createAgent,
        recordRun: async run => { recorded.push(run); },
        jobs: [],
      });

      await sched.runJob({ id: "offload-run", prompt: "inspect a large result" });
      sched.stop();

      assert.equal(recorded[0].artifactCount, 2);
      assert.equal(recorded[0].artifactBytes, 1500);
      assert.equal(Object.hasOwn(recorded[0], "artifactContent"), false);
    });
  });

  describe("runJob (freeform mode)", () => {
    const freeformJob = (overrides = {}) => ({
      id: "curator",
      enabled: true,
      trigger: { kind: "interval", everyMs: 60_000 },
      prompt: "summarise recent memories",
      provider: { name: "llamacpp", model: "qwen3:8b" },
      ...overrides,
    });

    test("drives createAgent + runAgentLoop and returns the answer", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      let builtWith = null;
      const createAgent = async (cfg) => {
        builtWith = cfg;
        return {
          runAgentLoop: async (messages, emitter) => {
            emitter.send({ type: "tool", name: "recall" });
            emitter.send({ type: "stream_end" });
            return `digest of: ${messages[0].content}`;
          },
        };
      };
      const sched = createAgentScheduler({ callTool: async () => "", createAgent, jobs: [] });

      const res = await sched.runJob(freeformJob());
      sched.stop();

      assert.strictEqual(res.verdict, "ok");
      assert.strictEqual(res.mode, "freeform");
      assert.strictEqual(res.answer, "digest of: summarise recent memories");
      assert.equal(builtWith.providerConfig, undefined);
      assert.equal(builtWith.spec.id, "background.curator");
      assert.deepStrictEqual(builtWith.spec.provider, { name: "llamacpp", model: "qwen3:8b" });
    });

    test("passes a stored AgentSpec to createAgent without legacy persona fields", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      let builtWith = null;
      const createAgent = async (cfg) => {
        builtWith = cfg;
        return { runAgentLoop: async () => "ok", provider: { model: "deepseek-chat" } };
      };
      const sched = createAgentScheduler({ callTool: async () => "", createAgent, jobs: [] });

      await sched.runJob(freeformJob({
        provider: undefined,
        persona: "legacy",
        character: "reviewer",
        spec: {
          id: "background.review",
          provider: { name: "deepseek", model: "deepseek-chat" },
          identity: { persona: "reviewer" },
          character: "security",
        },
      }));
      sched.stop();

      assert.equal(builtWith.persona, undefined);
      assert.equal(builtWith.character, undefined);
      assert.equal(builtWith.providerConfig, undefined);
      assert.equal(builtWith.spec.identity.persona, "reviewer");
      assert.equal(builtWith.spec.character, "security");
    });

    test("skips a freeform job when no createAgent factory is provided", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const sched = createAgentScheduler({ callTool: async () => "", jobs: [] });

      const res = await sched.runJob(freeformJob());
      sched.stop();
      assert.strictEqual(res, null);
    });

    test("times out a stuck freeform run", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const createAgent = async () => ({ runAgentLoop: () => new Promise(() => {}) }); // never resolves
      const sched = createAgentScheduler({ callTool: async () => "", createAgent, jobs: [] });

      const res = await sched.runJob(freeformJob({ timeoutMs: 20 }));
      sched.stop();

      assert.strictEqual(res.verdict, "error");
      assert.match(res.error, /timed out/);
    });

    const runWithLoop = async (runAgentLoop, overrides) => {
      process.env.APERIO_AGENT_JOBS = "on";
      const recorded = [];
      const sched = createAgentScheduler({
        callTool: async () => "", createAgent: async () => ({ runAgentLoop }), recordRun: async run => { recorded.push(run); }, jobs: [],
      });
      await sched.runJob(freeformJob(overrides));
      sched.stop();
      return recorded[0];
    };

    test("a timeout aborts the model call and any call that starts later", async () => {
      const controller = new AbortController();
      const late = new AbortController();
      let abortable;
      const run = await runWithLoop((_messages, _emitter, _opts, getAbort, setAbort) => {
        setAbort(controller);
        abortable = { getAbort, setAbort };
        return new Promise(() => {});
      }, { timeoutMs: 20 });

      assert.equal(controller.signal.aborted, true);
      assert.equal(abortable.getAbort().signal.aborted, true);
      abortable.setAbort(late);
      assert.equal(late.signal.aborted, true);
      assert.equal(run.verdict, "error");
      assert.match(run.error, /timed out/);
    });

    test("a job that finishes in time is not aborted", async () => {
      const controller = new AbortController();
      const run = await runWithLoop(async (_messages, _emitter, _opts, _getAbort, setAbort) => { setAbort(controller); return "ok"; });
      assert.equal(controller.signal.aborted, false);
      assert.equal(run.verdict, "ok");
    });
  });

  describe("gating", () => {
    test("does not schedule timers when APERIO_AGENT_JOBS != on", (t) => {
      delete process.env.APERIO_AGENT_JOBS;
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });

      const calls = [];
      const sched = createAgentScheduler({
        callTool: async (name) => { calls.push(name); return "ok"; },
        jobs: [stepsJob()],
      });

      t.mock.timers.tick(INITIAL_DELAY * 2);
      sched.stop();
      assert.strictEqual(calls.length, 0);
    });

    test("schedules enabled interval jobs after the initial delay when gated on", async (t) => {
      process.env.APERIO_AGENT_JOBS = "on";
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });

      const calls = [];
      const sched = createAgentScheduler({
        callTool: async (name) => { calls.push(name); return "ok"; },
        jobs: [stepsJob("job-a", 60_000)],
      });

      assert.strictEqual(calls.length, 0); // nothing before the delay
      t.mock.timers.tick(INITIAL_DELAY);
      await drain(); await drain();

      sched.stop();
      assert.deepStrictEqual(calls, ["backfill_embeddings", "deduplicate_memories"]);
    });

    test("ignores disabled jobs when scheduling", async (t) => {
      process.env.APERIO_AGENT_JOBS = "on";
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });

      const calls = [];
      const disabled = { ...stepsJob(), enabled: false };
      const sched = createAgentScheduler({
        callTool: async (name) => { calls.push(name); return "ok"; },
        jobs: [disabled],
      });

      t.mock.timers.tick(INITIAL_DELAY);
      await drain(); await drain();
      sched.stop();
      assert.strictEqual(calls.length, 0);
    });

    test("setEnabled flips auto-run at runtime", async (t) => {
      delete process.env.APERIO_AGENT_JOBS;            // boot off
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });

      const calls = [];
      const sched = createAgentScheduler({
        callTool: async (name) => { calls.push(name); return "ok"; },
        jobs: [stepsJob("job-a", 60_000)],
      });
      assert.strictEqual(sched.isEnabled(), false);

      sched.setEnabled(true);                          // turn on without restart
      assert.strictEqual(sched.isEnabled(), true);
      t.mock.timers.tick(INITIAL_DELAY);
      await drain(); await drain();
      assert.deepStrictEqual(calls, ["backfill_embeddings", "deduplicate_memories"]);

      sched.setEnabled(false);                         // turn off → no more ticks
      assert.strictEqual(sched.isEnabled(), false);
      calls.length = 0;
      t.mock.timers.tick(60_000 * 3);
      await drain();
      assert.strictEqual(calls.length, 0);
      sched.stop();
    });

    test("reload re-wires interval scheduling when active", async (t) => {
      process.env.APERIO_AGENT_JOBS = "on";
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });

      const calls = [];
      const sched = createAgentScheduler({
        callTool: async (name) => { calls.push(name); return "ok"; },
        jobs: [],                                       // nothing scheduled at boot
      });

      t.mock.timers.tick(INITIAL_DELAY);
      await drain();
      assert.strictEqual(calls.length, 0);

      sched.reload([stepsJob("job-a", 60_000)]);        // add a job at runtime
      t.mock.timers.tick(INITIAL_DELAY);
      await drain(); await drain();
      assert.deepStrictEqual(calls, ["backfill_embeddings", "deduplicate_memories"]);

      sched.reload([]);                                 // remove it → no more fires
      calls.length = 0;
      t.mock.timers.tick(60_000 * 3);
      await drain();
      assert.strictEqual(calls.length, 0);
      sched.stop();
    });

    test("reload while disabled only remembers the list", async (t) => {
      delete process.env.APERIO_AGENT_JOBS;
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });

      const calls = [];
      const sched = createAgentScheduler({
        callTool: async (name) => { calls.push(name); return "ok"; },
        jobs: [],
      });
      sched.reload([stepsJob("job-a", 60_000)]);        // no timers while off
      t.mock.timers.tick(INITIAL_DELAY * 2);
      await drain();
      assert.strictEqual(calls.length, 0);

      sched.setEnabled(true);                           // now uses the reloaded list
      t.mock.timers.tick(INITIAL_DELAY);
      await drain(); await drain();
      assert.deepStrictEqual(calls, ["backfill_embeddings", "deduplicate_memories"]);
      sched.stop();
    });
  });

  describe("watcher trigger (Phase 3)", () => {
    const watcherJob = (overrides = {}) => ({
      id: "on-change",
      enabled: true,
      trigger: { kind: "watcher", debounceMs: 20 },
      steps: [{ tool: "noop", input: {} }],
      ...overrides,
    });

    test("fires once with deduped changedFiles after a burst (freeform)", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const events = new EventEmitter();
      const runs = [];
      const sched = createAgentScheduler({
        callTool: async () => "",
        createAgent: async () => ({
          runAgentLoop: async (messages) => { runs.push(messages[0].content); return "done"; },
        }),
        jobs: [watcherJob({ id: "ff", steps: undefined, prompt: "what changed" })],
        watcherEvents: events,
      });

      events.emit("change", { kind: "codegraph", relPath: "a.js", op: "index" });
      events.emit("change", { kind: "docgraph", relPath: "b.md", op: "index" });
      events.emit("change", { kind: "codegraph", relPath: "a.js", op: "index" }); // dup

      await new Promise(r => setTimeout(r, 60));
      sched.stop();

      assert.strictEqual(runs.length, 1);                    // burst collapsed into one run
      assert.match(runs[0], /what changed/);                 // original prompt preserved
      assert.match(runs[0], /- a\.js/);
      assert.match(runs[0], /- b\.md/);
      assert.strictEqual((runs[0].match(/- a\.js/g) || []).length, 1); // a.js listed once
    });

    test("trigger.source filters which graph a job listens to", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const events = new EventEmitter();
      let runs = 0;
      const sched = createAgentScheduler({
        callTool: async () => { runs++; return "ok"; },
        jobs: [watcherJob({ trigger: { kind: "watcher", source: "docgraph", debounceMs: 20 } })],
        watcherEvents: events,
      });

      events.emit("change", { kind: "codegraph", relPath: "a.js", op: "index" }); // ignored
      await new Promise(r => setTimeout(r, 40));
      assert.strictEqual(runs, 0);

      events.emit("change", { kind: "docgraph", relPath: "b.md", op: "index" }); // matches
      await new Promise(r => setTimeout(r, 40));
      sched.stop();
      assert.strictEqual(runs, 1);
    });

    describe("files that change while the job runs (F-R4-A20-9)", () => {
      const settle = () => new Promise(r => setTimeout(r, 15));

      function setup(t) {
        process.env.APERIO_AGENT_JOBS = "on";
        const events = new EventEmitter();
        const prompts = [];
        const finish = [];
        const sched = createAgentScheduler({
          createAgent: async () => ({
            runAgentLoop: (messages) => { prompts.push(messages[0].content); return new Promise(resolve => finish.push(() => resolve("done"))); },
          }),
          jobs: [watcherJob({ steps: undefined, prompt: "look", trigger: { kind: "watcher", debounceMs: 1 } })],
          watcherEvents: events,
        });
        t.after(async () => { for (const end of finish) end(); await sched.stop(); });
        const change = async (relPath) => { events.emit("change", { kind: "codegraph", relPath }); await settle(); };
        const end = async () => { finish.at(-1)(); await settle(); };
        return { sched, prompts, change, end };
      }

      test("are given to one more run after the job", async (t) => {
        const { prompts, change, end } = setup(t);
        await change("a.js");
        await change("b.js");
        await change("c.js");
        assert.equal(prompts.length, 1);
        await end();
        assert.equal(prompts.length, 2);
        assert.match(prompts[1], /- b\.js\n- c\.js/);
        assert.doesNotMatch(prompts[1], /a\.js/);
        await end();
        assert.equal(prompts.length, 2);
      });

      test("a job that changes files in every run does not run for ever, and no file is lost", async (t) => {
        const { prompts, change, end } = setup(t);
        await change("a.js");
        await change("b.js");
        await end();
        await change("own.js");
        await end();
        assert.equal(prompts.length, 2, "a change in the extra run does not start a third run");
        await change("later.js");
        assert.equal(prompts.length, 3);
        assert.match(prompts[2], /- own\.js\n- later\.js/);
      });

      test("no extra run starts after stop", async (t) => {
        const { sched, prompts, change } = setup(t);
        await change("a.js");
        await change("b.js");
        sched.setEnabled(false);
        await settle();
        assert.equal(prompts.length, 1);
      });
    });

    test("does not wire watcher jobs when gated off", async () => {
      delete process.env.APERIO_AGENT_JOBS;
      const events = new EventEmitter();
      let runs = 0;
      const sched = createAgentScheduler({
        callTool: async () => { runs++; return "ok"; },
        jobs: [watcherJob({ trigger: { kind: "watcher", debounceMs: 20 } })],
        watcherEvents: events,
      });

      events.emit("change", { kind: "codegraph", relPath: "a.js", op: "index" });
      await new Promise(r => setTimeout(r, 40));
      sched.stop();
      assert.strictEqual(runs, 0);
    });

    test("stop() unsubscribes — no runs after teardown", async () => {
      process.env.APERIO_AGENT_JOBS = "on";
      const events = new EventEmitter();
      let runs = 0;
      const sched = createAgentScheduler({
        callTool: async () => { runs++; return "ok"; },
        jobs: [watcherJob({ trigger: { kind: "watcher", debounceMs: 20 } })],
        watcherEvents: events,
      });
      sched.stop();
      events.emit("change", { kind: "codegraph", relPath: "a.js", op: "index" });
      await new Promise(r => setTimeout(r, 40));
      assert.strictEqual(runs, 0);
    });
  });
});

describe("a failed job is saved as an error (F-R4-A20-3)", () => {
  const twoSteps = { id: "two", steps: [{ tool: "first" }, { tool: "second" }] };
  async function runSteps(answer) {
    const [calls, recorded] = [[], []];
    const sched = createAgentScheduler({
      callTool: async (name, _input, _meta, hooks) => { calls.push(name); return answer(name, hooks); },
      recordRun: async (run) => { recorded.push(run); },
    });
    const result = await sched.runJob(twoSteps);
    sched.stop();
    return { calls, result, run: recorded[0] };
  }

  test("a tool that answers with ❌ stops the job", async () => {
    const { calls, result, run } = await runSteps(() => "❌ Tool error (first): database is locked");
    assert.deepEqual(calls, ["first"]);
    assert.equal(run.verdict, "error");
    assert.match(run.error, /first.*database is locked/);
    assert.equal(result.entries[0].body, "❌ Tool error (first): database is locked");
  });

  test("a tool result that is marked as an error stops the job", async () => {
    const { calls, run } = await runSteps(async (_name, hooks) => {
      await hooks.onRawResult({ isError: true });
      return "No symbol matches";
    });
    assert.deepEqual(calls, ["first"]);
    assert.equal(run.verdict, "error");
    assert.match(run.error, /No symbol matches/);
  });

  async function runPrompt(events, answer) {
    const recorded = [];
    const sched = createAgentScheduler({
      createAgent: async () => ({
        provider: { name: "llamacpp", model: "m" },
        runAgentLoop: async (_messages, emitter) => { for (const event of events) emitter.send(event); return answer; },
      }),
      recordRun: async (run) => { recorded.push(run); },
    });
    await sched.runJob({ id: "prompt", prompt: "go" });
    sched.stop();
    return recorded[0];
  }

  test("a provider error is not saved as the answer of a prompt job", async () => {
    const run = await runPrompt([{ type: "tool", name: "recall" }, { type: "stream_end", text: "Request timeout", failed: true }], "Request timeout");
    assert.equal(run.verdict, "error");
    assert.equal(run.error, "Request timeout");
    assert.equal(run.answer, null);
    assert.equal(run.model, "m");
    assert.deepEqual(run.tools, ["recall"]);
  });

  test("a good answer after a failed try is ok", async () => {
    const run = await runPrompt([{ type: "stream_end", text: "x", failed: true }, { type: "stream_end", text: "done" }], "done");
    assert.equal(run.verdict, "ok");
    assert.equal(run.answer, "done");
  });
});

describe("a job that is stopped in the middle (F-R4-A20-6)", () => {
  const untilStopped = (signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve("❌ Stopped (slow): the user stopped this turn.")));

  function setup(overrides) {
    const rows = [];
    const sched = createAgentScheduler({
      startRun: async (run) => rows.push({ ...run }),
      recordRun: async ({ id, ...run }) => { rows[id - 1] = run; },
      ...overrides,
    });
    return { sched, rows };
  }

  test("a run is saved as running before the first step", async () => {
    let during;
    const { sched, rows } = setup({ callTool: async () => { during = structuredClone(rows); return "ok"; } });
    await sched.runJob({ id: "j", steps: [{ tool: "x" }] }, { kind: "manual" });
    assert.equal(during.length, 1);
    assert.deepEqual([during[0].jobId, during[0].verdict, during[0].trigger], ["j", "running", "manual"]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].verdict, "ok");
    await sched.stop();
  });

  test("stop ends a running step, skips the next one and saves interrupted", async () => {
    const calls = [];
    const { sched, rows } = setup({ callTool: async (name, _input, _meta, { signal }) => { calls.push(name); return untilStopped(signal); } });
    const run = sched.runJob({ id: "j", steps: [{ tool: "slow" }, { tool: "next" }] });
    await drain();
    await sched.stop();
    assert.equal((await run).verdict, "interrupted");
    assert.deepEqual(calls, ["slow"]);
    assert.equal(rows[0].verdict, "interrupted");
    assert.match(rows[0].error, /stopped/i);
  });

  test("stop ends the model call of a prompt job", async () => {
    let closed = false;
    const { sched, rows } = setup({
      createAgent: async () => ({
        runAgentLoop: async (_messages, _emitter, _opts, _getAbort, setAbort) => {
          const controller = new AbortController();
          setAbort(controller);
          await untilStopped(controller.signal);
          return "";
        },
        close: async () => { closed = true; },
      }),
    });
    const run = sched.runJob({ id: "j", prompt: "go" });
    await drain();
    sched.setEnabled(false);
    await sched.stop();
    assert.equal((await run).verdict, "interrupted");
    assert.equal(rows[0].verdict, "interrupted");
    assert.equal(closed, true);
  });

  test("stop does not wait for ever for a tool that does not listen", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { sched, rows } = setup({ callTool: () => new Promise(() => {}) });
    sched.runJob({ id: "j", steps: [{ tool: "deaf" }] });
    await drain();
    const stopped = sched.stop();
    t.mock.timers.tick(5_000);
    await stopped;
    assert.equal(rows[0].verdict, "running", "the next start marks it as interrupted");
  });
});

describe("interval jobs follow their schedule", () => {
  const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
  const NOW = Date.UTC(2027, 0, 1);
  const settle = async () => { for (let i = 0; i < 6; i++) await drain(); };

  function start(t, { jobs, lastRuns = {} }) {
    const previous = process.env.APERIO_AGENT_JOBS;
    process.env.APERIO_AGENT_JOBS = "on";
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
    const runs = [];
    const sched = createAgentScheduler({
      callTool: async () => "ok",
      jobs,
      lastRunAt: async (id) => lastRuns[id] ?? null,
      recordRun: async (run) => { runs.push(run.jobId); },
    });
    t.after(() => {
      sched.stop();
      if (previous === undefined) delete process.env.APERIO_AGENT_JOBS;
      else process.env.APERIO_AGENT_JOBS = previous;
    });
    const pass = async (ms, step = MINUTE) => {
      for (let left = ms; left > 0; left -= step) { t.mock.timers.tick(Math.min(step, left)); await settle(); }
    };
    return { sched, runs, pass };
  }
  const job = (id, everyMs) => ({ id, enabled: true, trigger: { kind: "interval", everyMs }, steps: [{ tool: "x" }] });
  const ago = (ms) => new Date(NOW - ms).toISOString();

  test("a job with a 30-day interval runs once, and again after 30 days", async (t) => {
    const { runs, pass } = start(t, { jobs: [job("monthly", 30 * DAY)] });
    await pass(2 * MINUTE);
    assert.deepEqual(runs, ["monthly"]);
    await pass(29 * DAY, HOUR);
    assert.equal(runs.length, 1);
    await pass(2 * DAY, HOUR);
    assert.equal(runs.length, 2);
  });

  test("a restart does not run a job that is not due", async (t) => {
    const { runs, pass } = start(t, { jobs: [job("daily", DAY)], lastRuns: { daily: ago(23 * HOUR) } });
    await pass(30 * MINUTE);
    assert.deepEqual(runs, []);
    await pass(31 * MINUTE);
    assert.deepEqual(runs, ["daily"]);
  });

  test("a job that missed its time while Aperio was off runs soon after the start, once", async (t) => {
    const { runs, pass } = start(t, { jobs: [job("daily", DAY)], lastRuns: { daily: ago(5 * DAY) } });
    await pass(20_000, 10_000);
    assert.deepEqual(runs, [], "not in the first 30 seconds");
    await pass(HOUR);
    assert.deepEqual(runs, ["daily"]);
  });

  test("an edit of another job does not run or delay the other jobs", async (t) => {
    const daily = job("daily", DAY);
    const { sched, runs, pass } = start(t, { jobs: [daily], lastRuns: { daily: ago(DAY - HOUR) } });
    await pass(MINUTE);
    for (let i = 0; i < 4; i++) { sched.reload([daily, job("other", 7 * DAY)]); await pass(20_000, 10_000); }
    assert.deepEqual(runs, ["other"]);
    await pass(HOUR);
    assert.deepEqual(runs, ["other", "daily"]);
  });

  test("a job runs at its interval", async (t) => {
    const { runs, pass } = start(t, { jobs: [job("often", 10 * MINUTE)] });
    await pass(31 * MINUTE);
    assert.equal(runs.length, 4);
  });
});

describe("a job that waits for approval", () => {
  const PENDING = "⚠️ Deletion pending confirmation\nTarget: /x/a.txt\nToken: del_0a1b2c3d4e5f\n\nThe user approves this deletion in Aperio.";
  const SANDBOX = sandboxAskTrailer({ token: "sbx_0a1b2c3d4e5f", paths: [], folder: null, kind: "run", target: "ls" });

  async function runWith({ steps, callTool, createAgent, prompt }) {
    const recorded = [];
    const notes = [];
    const sched = createAgentScheduler({
      callTool, createAgent, jobs: [],
      recordRun: async (run) => { recorded.push(run); },
      notify: (note) => { notes.push(note); },
    });
    const result = await sched.runJob({ id: "waits", steps, prompt });
    sched.stop();
    return { result, run: recorded[0], note: notes[0] };
  }

  const deleteStep = { tool: "delete_file", input: { path: "/x/a.txt" } };

  test("a step is saved as needs_approval, with the id of the approval", async () => {
    const { result, run, note } = await runWith({ steps: [deleteStep], callTool: async () => PENDING });
    assert.deepEqual([result.verdict, run.verdict, note.verdict], ["needs_approval", "needs_approval", "needs_approval"]);
    assert.deepEqual(run.interruptIds, ["del_0a1b2c3d4e5f"]);
  });

  test("a script step that asks to run is saved as needs_approval", async () => {
    const { run } = await runWith({ steps: [{ tool: "run_shell", input: { command: "ls" } }], callTool: async () => SANDBOX });
    assert.equal(run.verdict, "needs_approval");
    assert.deepEqual(run.interruptIds, ["sbx_0a1b2c3d4e5f"]);
  });

  test("a prompt job is saved as needs_approval", async () => {
    const createAgent = async () => ({
      provider: { name: "llamacpp", model: "m" },
      runAgentLoop: async (_messages, emitter) => {
        emitter.send({ type: "action_confirm_pending", token: "del_0a1b2c3d4e5f", tool: "delete_file" });
        return "I asked.";
      },
    });
    const { run } = await runWith({ prompt: "clean up", createAgent });
    assert.equal(run.verdict, "needs_approval");
    assert.deepEqual(run.interruptIds, ["del_0a1b2c3d4e5f"]);
    assert.equal(run.answer, "I asked.");
  });

  test("an error after the question stays an error and keeps the approval id", async () => {
    let calls = 0;
    const callTool = async () => { if (calls++) throw new Error("boom"); return PENDING; };
    const { run } = await runWith({ steps: [deleteStep, { tool: "recall", input: {} }], callTool });
    assert.equal(run.verdict, "error");
    assert.deepEqual(run.interruptIds, ["del_0a1b2c3d4e5f"]);
  });

  test("text from a tool that never asks does not count", async () => {
    const { run } = await runWith({ steps: [{ tool: "recall", input: {} }], callTool: async () => PENDING });
    assert.equal(run.verdict, "ok");
    assert.deepEqual(run.interruptIds, []);
  });
});

describe("saved job limits are enforced (F-R4-A18-3)", () => {
  const start = (deps) => createAgentScheduler({ jobs: [], callTool: async () => "ok", ...deps });
  const agentFor = (loop = async () => "done", extra = {}) => {
    const built = [];
    let closed = 0;
    const createAgent = async (cfg) => {
      built.push(cfg);
      return { runAgentLoop: loop, provider: { name: "llamacpp", model: "m" }, close: async () => { closed++; }, ...extra };
    };
    return { createAgent, built, closed: () => closed };
  };

  test("a step outside the allowlist stops the job before any step runs", async () => {
    const calls = [];
    const sched = start({ callTool: async (name) => { calls.push(name); return "ok"; } });
    const res = await sched.runJob({ id: "j", steps: [{ tool: "recall" }, { tool: "delete_file" }], spec: { toolAllowlist: ["recall"] } });
    assert.equal(res.verdict, "error");
    assert.match(res.error, /delete_file/);
    assert.deepEqual(calls, []);
  });

  test("a step outside the file limit is refused", async () => {
    const calls = [];
    const sched = start({ callTool: async (name) => { calls.push(name); return "ok"; } });
    const res = await sched.runJob({ id: "j", steps: [{ tool: "read_file", input: { path: "/etc/hosts" } }], spec: { filesystem: { read: ["/no/such/folder"] } } });
    assert.equal(res.verdict, "error");
    assert.match(res.error, /Permission denied/);
    assert.deepEqual(calls, []);
  });

  test("steps stop at the time limit", async () => {
    const calls = [];
    const sched = start({ callTool: async (name) => { calls.push(name); await new Promise((resolve) => setTimeout(resolve, 60)); return "ok"; } });
    const res = await sched.runJob({ id: "j", steps: [{ tool: "a" }, { tool: "b" }], spec: { timeoutMs: 20 } });
    assert.match(res.error, /timed out after 20ms/);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(calls, ["a"]);
  });

  test("a prompt job gives its limits to the agent, uses spec.timeoutMs, and closes the agent", async () => {
    const limited = agentFor();
    await start(limited).runJob({ id: "j", prompt: "p", spec: { filesystem: { read: ["/x"] } } });
    assert.deepEqual(limited.built[0].enforceSpecPermissions, { filesystem: true, memory: false });
    assert.equal(limited.closed(), 1);

    const free = agentFor();
    await start(free).runJob({ id: "j", prompt: "p" });
    assert.equal(free.built[0].enforceSpecPermissions, false);

    const slow = agentFor(() => new Promise(() => {}));
    const res = await start(slow).runJob({ id: "j", prompt: "p", spec: { timeoutMs: 20 } });
    assert.match(res.error, /timed out after 20ms/);
    assert.equal(slow.closed(), 1);
  });

  test("a tool list is refused when the real provider is Codex", async () => {
    let ran = false;
    const codex = agentFor(async () => { ran = true; }, { provider: { name: "codex" } });
    const res = await start(codex).runJob({ id: "j", prompt: "p", spec: { toolAllowlist: ["recall"] } });
    assert.match(res.error, /codex/);
    assert.equal(ran, false);
    assert.equal(codex.closed(), 1);
  });
});
