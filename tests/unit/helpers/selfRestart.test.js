// tests/lib/helpers/selfRestart.test.js
import "#require-box";
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { rememberLaunchEnv } from "../../../lib/helpers/launchEnv.js";
import { becomeReplacement, isSupervised, replacementEnv } from "../../../lib/helpers/selfRestart.js";

// Snapshot the env vars isSupervised() reads, so each test starts clean.
const KEYS = ["APERIO_SUPERVISED", "KUBERNETES_SERVICE_HOST", "pm_id", "INVOCATION_ID"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function clearEnv() {
  for (const k of KEYS) delete process.env[k];
}

afterEach(() => {
  clearEnv();
  for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
});

describe("isSupervised — explicit override wins", () => {
  test("APERIO_SUPERVISED=1 forces true", () => {
    clearEnv();
    process.env.APERIO_SUPERVISED = "1";
    assert.equal(isSupervised(), true);
  });

  test("APERIO_SUPERVISED=0 forces false even when other signals are present", () => {
    clearEnv();
    process.env.APERIO_SUPERVISED = "0";
    process.env.pm_id = "3";
    process.env.KUBERNETES_SERVICE_HOST = "10.0.0.1";
    assert.equal(isSupervised(), false);
  });
});

describe("a restart reads .env again", () => {
  test("the new process gets the launch environment, not values loaded from .env later", (t) => {
    t.after(() => { delete process.env.TEST_FROM_SHELL; delete process.env.TEST_FROM_DOTENV; });
    process.env.TEST_FROM_SHELL = "shell";
    rememberLaunchEnv();
    process.env.TEST_FROM_SHELL = "changed while running";
    process.env.TEST_FROM_DOTENV = "off";
    const env = replacementEnv();
    assert.equal(env.TEST_FROM_SHELL, "shell");
    assert.equal("TEST_FROM_DOTENV" in env, false);
    assert.equal(env.APERIO_RESTART, "1");
  });
});

describe("becomeReplacement keeps the terminal", () => {
  const args = [...process.execArgv, ...process.argv.slice(1)];
  const keepExitCode = (t) => { const before = process.exitCode; t.after(() => { process.exitCode = before; }); };

  test("replaces the process in place where the platform can", () => {
    const calls = [];
    becomeReplacement({ platform: "darwin", execve: (...call) => calls.push(call), run: () => assert.fail("no child") });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], process.execPath);
    assert.deepEqual(calls[0][1], [process.execPath, ...args]);
    assert.equal(calls[0][2].APERIO_RESTART, "1");
  });

  test("on Windows it waits for an attached child and passes on its exit code", (t) => {
    keepExitCode(t);
    const calls = [];
    becomeReplacement({ platform: "win32", execve: () => assert.fail("not on Windows"), run: (...call) => { calls.push(call); return { status: 3 }; } });
    assert.deepEqual(calls[0].slice(0, 2), [process.execPath, args]);
    assert.equal(calls[0][2].stdio, "inherit");
    assert.equal("detached" in calls[0][2], false);
    assert.equal(process.exitCode, 3);
  });

  test("a failed replace in place falls back to the attached child", (t) => {
    keepExitCode(t);
    t.mock.method(console, "error", () => {});
    let ran = 0;
    becomeReplacement({ platform: "linux", execve: () => { throw new Error("no"); }, run: () => { ran++; return { status: 0 }; } });
    assert.equal(ran, 1);
  });
});

describe("isSupervised — auto-detected supervisors", () => {
  test("PM2 (pm_id) → true", () => {
    clearEnv();
    process.env.pm_id = "0";
    assert.equal(isSupervised(), true);
  });

  test("Kubernetes (KUBERNETES_SERVICE_HOST) → true", () => {
    clearEnv();
    process.env.KUBERNETES_SERVICE_HOST = "10.0.0.1";
    assert.equal(isSupervised(), true);
  });

  test("systemd (INVOCATION_ID) → true", () => {
    clearEnv();
    process.env.INVOCATION_ID = "abc123";
    assert.equal(isSupervised(), true);
  });
});
