import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { assertJobLimits, jobEnforcement, jobTimeoutMs } from "../../../lib/agent/job-limits.js";

const job = (spec, extra = {}) => ({ id: "j", prompt: "do it", spec, ...extra });

describe("background job limits", () => {
  test("a job with no limits passes, also with Codex", () => {
    assertJobLimits(job({ provider: { name: "codex" } }));
    assertJobLimits({ id: "j", steps: [{ tool: "recall" }] });
    assert.equal(jobEnforcement(job({})), false);
  });

  test("a limit that cannot be kept is refused", () => {
    for (const [spec, expected] of [
      [{ interruptPolicy: { mode: "always" } }, /interruptPolicy/],
      [{ interruptPolicy: { allowEdit: false } }, /interruptPolicy/],
      [{ filesystem: { execute: ["/x"] } }, /filesystem\.execute/],
      [{ provider: { name: "codex" }, toolAllowlist: ["recall"] }, /codex/],
      [{ provider: { name: "codex" }, filesystem: { read: ["/x"] } }, /codex/],
      [{ provider: { name: "codex" }, memoryScopes: ["user"] }, /codex/],
    ]) assert.throws(() => assertJobLimits(job(spec)), (err) => err instanceof TypeError && expected.test(err.message));
    assert.throws(() => assertJobLimits(job({ toolAllowlist: ["recall"] }), "codex"), /codex/);
  });

  test("a step outside the allowlist is refused", () => {
    const steps = [{ tool: "recall" }, { tool: "delete_file" }];
    assert.throws(() => assertJobLimits({ id: "j", steps, spec: { toolAllowlist: ["recall"] } }), /delete_file/);
    assertJobLimits({ id: "j", steps, spec: { toolAllowlist: ["recall", "delete_file"] } });
    assertJobLimits({ id: "j", steps, spec: { toolAllowlist: null } });
  });

  test("only the limits that are set are enforced", () => {
    assert.deepEqual(jobEnforcement(job({ filesystem: { read: ["/x"] } })), { filesystem: true, memory: false });
    assert.deepEqual(jobEnforcement(job({ memoryScopes: ["user"] })), { filesystem: false, memory: true });
  });

  test("the time limit of the spec is used, and the job value wins", () => {
    assert.equal(jobTimeoutMs(job({ timeoutMs: 50 })), 50);
    assert.equal(jobTimeoutMs(job({ timeoutMs: 50 }, { timeoutMs: 70 })), 70);
    assert.equal(jobTimeoutMs(job({})), null);
  });
});
