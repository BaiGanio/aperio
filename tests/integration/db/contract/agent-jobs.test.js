// tests/integration/db/contract/agent-jobs.test.js
// Shared contract: agent job definitions + run history, run identically
// against a real SqliteStore and (opt-in) a real PostgresStore. See
// backends.js for why.

import "#require-box";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { contractBackends, postgresSkipNotice, contractId } from "./backends.js";

postgresSkipNotice(test);

for (const backend of await contractBackends()) {
  describe(`agent jobs store contract [${backend.name}]`, () => {
    let store;
    before(async () => { store = await backend.getStore(); });
    after(async () => { await backend.teardown(store); });

    test("upsertAgentJob -> getAgentJob roundtrips a freeform job", async () => {
      const id = contractId("job");
      const saved = await store.upsertAgentJob({
        id, enabled: false,
        trigger: { kind: "interval", everyMs: 3600000 },
        prompt: "Summarise recent memories.",
      });
      assert.equal(saved.id, id);
      assert.equal(saved.enabled, false);
      assert.equal(saved.prompt, "Summarise recent memories.");

      const fetched = await store.getAgentJob(id);
      assert.equal(fetched.prompt, "Summarise recent memories.");

      await store.deleteAgentJob(id);
    });

    test("upsertAgentJob overwrites an existing job by id", async () => {
      const id = contractId("job-overwrite");
      await store.upsertAgentJob({ id, enabled: true, prompt: "v1" });
      const updated = await store.upsertAgentJob({ id, enabled: true, prompt: "v2" });
      assert.equal(updated.prompt, "v2");
      await store.deleteAgentJob(id);
    });

    test("listAgentJobs includes a newly upserted job", async () => {
      const id = contractId("job-list");
      await store.upsertAgentJob({ id, enabled: true, prompt: "x" });
      const jobs = await store.listAgentJobs();
      assert.ok(jobs.some((j) => j.id === id));
      await store.deleteAgentJob(id);
    });

    test("getAgentJob returns null for a missing id", async () => {
      assert.equal(await store.getAgentJob(contractId("missing")), null);
    });

    test("deleteAgentJob reports whether a job existed", async () => {
      const id = contractId("job-delete");
      await store.upsertAgentJob({ id, enabled: true, prompt: "x" });
      assert.equal(await store.deleteAgentJob(id), true);
      assert.equal(await store.deleteAgentJob(id), false);
      assert.equal(await store.getAgentJob(id), null);
    });

    test("recordAgentRun -> listAgentRuns orders newest first and respects limit", async () => {
      const jobId = contractId("job-runs");
      const earlier = new Date(Date.now() - 2 * 86400000).toISOString();
      const later = new Date(Date.now() - 1 * 86400000).toISOString();
      await store.recordAgentRun({
        jobId, startedAt: earlier, verdict: "ok", mode: "steps", trigger: "manual",
        tools: ["recall"], answer: "done",
      });
      await store.recordAgentRun({
        jobId, startedAt: later, verdict: "error", mode: "steps", trigger: "interval", error: "boom",
      });

      const runs = await store.listAgentRuns(jobId);
      assert.equal(runs.length, 2);
      assert.equal(runs[0].verdict, "error", "newest first");
      assert.equal(runs[1].verdict, "ok");
      assert.deepEqual(runs[1].tools, ["recall"], "JSON round-trips to an array");

      const limited = await store.listAgentRuns(jobId, 1);
      assert.equal(limited.length, 1);

      for (const run of runs) await store.deleteAgentRun(run.id);
    });

    test("a run is saved at the start, and the end updates the same row", async () => {
      const jobId = contractId("job-live");
      const startedAt = new Date().toISOString();
      const id = await store.recordAgentRun({ jobId, startedAt, verdict: "running", mode: "steps" });
      await store.recordAgentRun({ id, jobId, startedAt, finishedAt: startedAt, durationMs: 5, verdict: "ok", mode: "steps", tools: ["recall"], answer: "done" });
      const runs = await store.listAgentRuns(jobId);
      assert.equal(runs.length, 1);
      assert.deepEqual([runs[0].verdict, runs[0].duration_ms, runs[0].answer, runs[0].started_at], ["ok", 5, "done", startedAt]);
      assert.deepEqual(runs[0].tools, ["recall"]);
      await store.deleteAgentRun(id);
    });

    test("interruptAgentRuns marks only the runs that did not end", async () => {
      const jobId = contractId("job-crashed");
      const startedAt = new Date().toISOString();
      await store.recordAgentRun({ jobId, startedAt, verdict: "ok", mode: "steps" });
      await store.recordAgentRun({ jobId, startedAt, verdict: "running", mode: "steps" });
      assert.ok(await store.interruptAgentRuns("Aperio stopped") >= 1);
      const runs = await store.listAgentRuns(jobId);
      assert.deepEqual(runs.map((run) => [run.verdict, run.error]), [["interrupted", "Aperio stopped"], ["ok", null]]);
      assert.equal(await store.interruptAgentRuns("again"), 0);
      for (const run of runs) await store.deleteAgentRun(run.id);
    });

    test("recordAgentRun links the approvals of the run, and no others", async () => {
      const ask = () => store.createAgentInterrupt({
        id: contractId("del"), sessionId: contractId("session"), toolName: "delete_file",
        canonicalArguments: { path: "/x" }, digest: "sha256:x", allowedDecisions: ["approve", "reject"],
      });
      const [mine, other] = [await ask(), await ask()];
      const runId = await store.recordAgentRun({
        jobId: contractId("job-asks"), startedAt: new Date().toISOString(), verdict: "needs_approval", mode: "steps", interruptIds: [mine.id],
      });
      const linked = await store.listAgentInterrupts({ runId: String(runId), status: null });
      assert.deepEqual(linked.map((row) => row.id), [mine.id]);
      assert.equal((await store.getAgentInterrupt(other.id)).run_id, null);
      await store.deleteAgentRun(runId);
    });

    test("listAgentRuns returns [] for a job with no runs", async () => {
      assert.deepEqual(await store.listAgentRuns(contractId("no-runs")), []);
    });

    test("deleteAgentRun reports hit/miss", async () => {
      const jobId = contractId("job-run-delete");
      await store.recordAgentRun({ jobId, startedAt: new Date().toISOString(), verdict: "ok", mode: "steps" });
      const [run] = await store.listAgentRuns(jobId);
      assert.equal(await store.deleteAgentRun(run.id), true);
      assert.equal(await store.deleteAgentRun(run.id), false);
    });

    test("a run keeps the owner of its files, and getAgentRun finds it (F-R4-A08-4)", async () => {
      const jobId = contractId("job-owner");
      const startedAt = new Date().toISOString();
      const artifactOwner = contractId("owner");
      const run = { jobId, startedAt, verdict: "running", mode: "freeform", artifactOwner };
      const id = await store.recordAgentRun(run);
      await store.recordAgentRun({ ...run, id, verdict: "ok", tools: ["recall"] });

      const saved = await store.getAgentRun(Number(id));
      assert.deepEqual([saved.job_id, saved.artifact_owner, saved.started_at, saved.tools], [jobId, artifactOwner, startedAt, ["recall"]]);
      assert.deepEqual(saved, (await store.listAgentRuns(jobId))[0]);

      await store.deleteAgentRun(id);
      assert.equal(await store.getAgentRun(Number(id)), null);
      assert.equal(await store.recordAgentRun({ ...run, id, verdict: "ok" }), null, "a deleted run does not come back");
      assert.deepEqual(await store.listAgentRuns(jobId), []);
    });

    test("pruneAgentRuns removes runs older than the retention window", async () => {
      const jobId = contractId("job-prune");
      const old = new Date(Date.now() - 40 * 86400000).toISOString();
      const recent = new Date(Date.now() - 2 * 86400000).toISOString();
      await store.recordAgentRun({ jobId, startedAt: old, verdict: "ok", mode: "steps" });
      await store.recordAgentRun({ jobId, startedAt: recent, verdict: "ok", mode: "steps" });

      const before = await store.listAgentRuns(jobId);
      assert.equal(before.length, 2);

      await store.pruneAgentRuns(30);
      const after = await store.listAgentRuns(jobId);
      assert.equal(after.length, 1);
      assert.equal(after[0].started_at, recent);

      await store.deleteAgentRun(after[0].id);
    });
  });
}
