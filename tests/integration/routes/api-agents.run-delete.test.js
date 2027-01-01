import "#require-box";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mountAgentRoutes } from "../../../lib/routes/api-agents.js";
import { createAgentScheduler } from "../../../lib/workers/agent-scheduler.js";
import { createArtifactStore } from "../../../lib/context/artifactStore.js";

let rootDir;
let artifactStore;
let store;

function memoryStore() {
  const rows = new Map();
  return {
    rows,
    async recordAgentRun({ id, ...run }) {
      if (id != null && !rows.has(id)) return null;
      const runId = id ?? rows.size + 1;
      rows.set(runId, { id: runId, artifact_owner: run.artifactOwner ?? null, ...run });
      return runId;
    },
    getAgentRun: async (id) => rows.get(id) ?? null,
    deleteAgentRun: async (id) => rows.delete(id),
  };
}

function deleteRoute() {
  let handler;
  const ignore = () => {};
  mountAgentRoutes(
    { get: ignore, put: ignore, post: ignore, delete: (path, fn) => { if (path.endsWith("/:runId")) handler = fn; } },
    { store, artifactStore },
  );
  return async (runId) => {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await handler({ params: { id: "j", runId: String(runId) } }, res);
    return res.code;
  };
}

function runJob(duringRun = async () => {}) {
  const runAgentLoop = async (_messages, _emitter, opts) => {
    await duringRun();
    const { artifactScope: scope, artifactOwnerId: ownerId } = opts;
    artifactStore.put({ scope, ownerId, sourceTool: "read_file", content: "big result" });
    return "done";
  };
  const scheduler = createAgentScheduler({
    createAgent: async () => ({ runAgentLoop }),
    startRun: (run) => store.recordAgentRun(run),
    recordRun: (run) => store.recordAgentRun(run),
    artifactStore,
  });
  return scheduler.runJob({ id: "j", prompt: "go" });
}

const ownerDirs = () => readdirSync(join(rootDir, "runs"));

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), "aperio-run-delete-"));
  artifactStore = createArtifactStore({ rootDir });
  store = memoryStore();
});

afterEach(() => rmSync(rootDir, { recursive: true, force: true }));

describe("DELETE /agents/:id/runs/:runId removes the files of the run (F-R4-A08-4)", () => {
  test("the files of the deleted run are gone, and other runs keep theirs", async () => {
    await runJob();
    await runJob();
    const [first, second] = [...store.rows.values()].map((row) => row.artifact_owner);
    assert.equal(ownerDirs().length, 2);

    assert.equal(await deleteRoute()(1), 200);

    assert.deepEqual(artifactStore.listIds({ scope: "run", ownerId: first }), []);
    assert.deepEqual(ownerDirs(), [second]);
    assert.equal(store.rows.has(1), false);
  });

  test("a run that is deleted while it works leaves no files at its end", async () => {
    const remove = deleteRoute();
    await runJob(() => remove(1));
    assert.equal(store.rows.size, 0);
    assert.deepEqual(ownerDirs(), []);
  });

  test("an old run without a saved owner can be deleted", async () => {
    store.rows.set(7, { id: 7, artifact_owner: null });
    assert.equal(await deleteRoute()(7), 200);
    assert.equal(await deleteRoute()(7), 404);
  });
});
