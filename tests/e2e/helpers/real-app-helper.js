// tests/e2e/helpers/real-app-helper.js
//
// Test helpers for the real-app E2E harness.
//
// Usage:
//   import { startRealApp, request } from "../helpers/real-app-helper.js";
//
//   test("my test", async (t) => {
//     const app = await startRealApp(t);
//     const res = await request(app, "/api/version");
//     assert.equal(res.status, 200);
//     await app.stop();
//   });

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { request as httpRequest } from "node:http";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(__dirname, "..", "fixtures", "real-app-server.js");

const READY_TIMEOUT = 15_000;
const TERM_TIMEOUT = 5_000;
const KILL_TIMEOUT = 1_000;
const REQUEST_TIMEOUT = 15_000;

/**
 * Build an idempotent child-process stop function that resolves only after exit.
 * `child.killed` cannot be used as an exit check: Node sets it as soon as a
 * signal is sent, even when the process remains alive.
 *
 * @param {import("node:child_process").ChildProcess} child
 * @param {object=} options
 * @param {number=} options.termTimeout
 * @param {number=} options.killTimeout
 * @returns {() => Promise<void>}
 */
export function createChildStop(child, options = {}) {
  const {
    termTimeout = TERM_TIMEOUT,
    killTimeout = KILL_TIMEOUT,
  } = options;
  let stopPromise = null;

  return function stop() {
    if (child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve();
    }
    if (stopPromise) return stopPromise;

    stopPromise = new Promise((resolve, reject) => {
      let termTimer;
      let killTimer;
      let settled = false;

      const cleanup = () => {
        clearTimeout(termTimer);
        clearTimeout(killTimer);
        child.off("exit", onExit);
        child.off("error", onError);
      };
      const onExit = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const forceKill = () => {
        if (child.exitCode !== null || child.signalCode !== null) {
          onExit();
          return;
        }

        try {
          child.kill("SIGKILL");
        } catch (err) {
          onError(err);
          return;
        }
        killTimer = setTimeout(() => {
          onError(new Error(
            `Fixture process ${child.pid ?? "unknown"} did not exit after SIGKILL`
          ));
        }, killTimeout);
      };

      child.once("exit", onExit);
      child.once("error", onError);
      termTimer = setTimeout(forceKill, termTimeout);

      try {
        child.kill("SIGTERM");
      } catch (err) {
        onError(err);
      }
    });

    return stopPromise;
  };
}

/**
 * Start the real-app server fixture as a child process.
 *
 * @param {object}        t         Node test context (for t.after cleanup)
 * @param {object=}       options
 * @param {number=}       options.readyTimeout  Milliseconds to wait for READY
 * @param {object=}       options.env           Extra env vars for the child
 * @param {(runtimeRoot: string) => (void|Promise<void>)=} options.prepareRuntime
 *   Optional setup hook that runs after the temporary root is created and
 *   before the child starts. A failing hook removes the temporary root.
 * @returns {Promise<{port: number, pid: number, stop: () => Promise<void>,
 *   stdout: string[], stderr: string[]}>}
 */
export async function startRealApp(t, options = {}) {
  const { readyTimeout = READY_TIMEOUT, env = {}, prepareRuntime } = options;
  const runtimeRoot = mkdtempSync(resolve(tmpdir(), "aperio-e2e-"));
  mkdirSync(resolve(runtimeRoot, "var"));
  writeFileSync(resolve(runtimeRoot, "var", "pricing-cache.json"), JSON.stringify({ fetchedAt: Date.now(), models: {} }));
  try {
    await prepareRuntime?.(runtimeRoot);
  } catch (err) {
    rmSync(runtimeRoot, { recursive: true, force: true });
    throw err;
  }

  // Child process env — build from current env + overrides
  // PORT=0 by default so ensurePort() never races on a shared port.
  // Individual tests can override via the env option.
  const childEnv = {
    ...process.env,
    PORT: "0",
    NODE_ENV: "test",
    APERIO_BENCHMARK_RUN: "1",
    ...env,
    APERIO_E2E_ROOT: runtimeRoot,
    APERIO_RUNTIME_ROOT: runtimeRoot,
  };

  const child = spawn(process.execPath, [FIXTURE], {
    stdio: ["ignore", "pipe", "pipe"],
    env: childEnv,
    cwd: runtimeRoot,
  });

  const stopChild = createChildStop(child);
  let cleanupPromise = null;
  const stop = () => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = stopChild().finally(() => {
      rmSync(runtimeRoot, { recursive: true, force: true });
    });
    return cleanupPromise;
  };

  const stdoutLines = [];
  const stderrLines = [];
  let bootingData = null;
  let readyData = null;

  child.stdout.on("data", (chunk) => {
    const lines = chunk.toString().split("\n").filter(Boolean);
    for (const line of lines) {
      stdoutLines.push(line);
      try {
        const parsed = JSON.parse(line);
        if (parsed.type === "booting") bootingData = parsed;
        if (parsed.type === "ready") readyData = parsed;
      } catch {
        // Non-JSON output (e.g., logger lines) — ignore
      }
    }
  });

  child.stderr.on("data", (chunk) => {
    stderrLines.push(chunk.toString());
  });

  // Wait for the READY line
  let port;
  try {
    port = await new Promise((resolve, reject) => {
      if (readyData?.port) {
        resolve(readyData.port);
        return;
      }

      const tid = setTimeout(() => {
        const lastLines = stdoutLines.slice(-10).join("\n");
        reject(new Error(
          `Real-app fixture did not produce READY within ${readyTimeout}ms.\n` +
          `Last stdout lines:\n${lastLines}\n` +
          `Stderr:\n${stderrLines.slice(-5).join("\n")}`
        ));
      }, readyTimeout);

      const check = (chunk) => {
        const lines = chunk.toString().split("\n").filter(Boolean);
        for (const line of lines) {
          try {
            const parsed = JSON.parse(line);
            if (parsed.type === "ready" && parsed.port) {
              clearTimeout(tid);
              resolve(parsed.port);
              return;
            }
          } catch { /* partial line — wait for more */ }
        }
      };

      child.stdout.on("data", check);
      child.on("exit", (code) => {
        clearTimeout(tid);
        reject(new Error(
          `Fixture exited early (code ${code}) before READY\n` +
          `Last stdout lines:\n${stdoutLines.slice(-10).join("\n")}\n` +
          `Stderr:\n${stderrLines.slice(-5).join("\n")}`
        ));
      });
    });
  } catch (err) {
    await stop().catch(() => {});
    throw err;
  }

  // Register cleanup. Give SIGTERM a bounded grace period, then escalate and
  // continue waiting until the child has actually exited.
  // Register test-level cleanup when a test context is provided.
  // When t is null (suite-level manual lifecycle), the caller manages cleanup.
  if (t && typeof t.after === "function") {
    t.after(async () => {
      try { await stop(); } catch { /* best-effort cleanup */ }
    });
  }

  return {
    port,
    pid: readyData?.pid ?? child.pid,
    stop,
    stdout: stdoutLines,
    stderr: stderrLines,
    bootingData,
    readyData,
    runtimeRoot,
  };
}

/**
 * Make an HTTP request to the running fixture.
 *
 * @param {object}  app        Returned from startRealApp()
 * @param {string}  path       URL path (e.g., "/api/version")
 * @param {object=} options
 * @param {string=} options.method      HTTP method (default: "GET")
 * @param {object=} options.headers     Request headers
 * @param {string=} options.body        Request body (string)
 * @param {number=} options.timeout     Inactivity timeout in milliseconds
 * @returns {Promise<{status: number, headers: object, body: string, json: object|undefined}>}
 */
export function request(app, path, options = {}) {
  const {
    method = "GET",
    headers = {},
    body,
    timeout = REQUEST_TIMEOUT,
  } = options;
  const { port } = app;

  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname: "127.0.0.1", port, path, method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("aborted", () => reject(new Error(
          `${method} ${path} response was aborted`
        )));
        res.on("error", reject);
        res.on("end", () => {
          const bodyStr = Buffer.concat(chunks).toString("utf8");
          let json;
          try { json = JSON.parse(bodyStr); } catch { /* not JSON */ }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: bodyStr,
            json,
          });
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(timeout, () => {
      req.destroy(new Error(`${method} ${path} timed out after ${timeout}ms`));
    });
    if (body) req.write(body);
    req.end();
  });
}
