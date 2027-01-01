import "#require-box";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const setup = readFileSync(new URL("../../../public/setup.html", import.meta.url), "utf8");
const setupScript = readFileSync(new URL("../../../public/scripts/setup.js", import.meta.url), "utf8");
const setupSource = `${setup}\n${setupScript}`;

test("setup page exposes quantitative model-download UI states", () => {
  for (const state of ["downloading", "completed", "failed", "aborted"]) {
    assert.match(setupSource, new RegExp(`status.*${state}|${state}.*status`));
  }
  assert.match(setupSource, /total unknown/);
  assert.match(setupSource, /Resuming download/);
  assert.match(setupSource, /ETA/);
  assert.match(setupSource, /addEventListener\("progress"/);
  assert.match(setupSource, /is-indeterminate/);
  assert.match(setupScript, /if \(download\) applyDownloadProgress\(download\)/);
  assert.match(setupSource, /cachedModels/);
  assert.match(setupSource, /Installed/);
  assert.match(setupSource, /Download the recommended model/);
});

test("setup screen switching overrides hidden CSP placeholder styles", () => {
  assert.match(setupScript, /el\.style\.display = "flex"/);
  assert.match(setupScript, /progressView\.style\.display = "block"/);
});

test("a completed snapshot reveals the launch action without the one-shot complete event", () => {
  assert.match(setupScript, /if \(done === STEPS\.length\) \{\s*es\.close\(\);\s*showDone\(\);/);
  assert.match(setupScript, /if \(completionShown\) return/);
});

test("setup failure UI never invents model-download progress", () => {
  assert.doesNotMatch(setupScript, /fill\.style\.width = "35%"/);
  assert.match(setupScript, /Download did not start/);
  assert.match(setupScript, /Transfer interrupted — retry will resume/);
  assert.match(setupScript, /setup_step_of", \{ n: done, total \}/);
  assert.doesNotMatch(setupScript, /applyDownloadProgress\(\{ status:.*data\.message/);
  assert.match(setupScript, /if \(!e\.data\) return/);
  assert.match(setupScript, /resetDownloadProgress\(\)/);
});

test("the setup page shows why the app did not start, and lets the user try again (F-R4-A01-3)", async () => {
  const start = setupScript.indexOf("function waitForAppReady()");
  const code = setupScript.slice(start, setupScript.indexOf("function showStartError(msg)"));
  const button = { disabled: false, querySelector: () => ({ dataset: {} }) };
  const shown = [];
  let tick;
  const run = new Function("document", "fetch", "setInterval", "clearInterval", "window", "_t", "showStartError", `${code}; waitForAppReady();`);
  let stopped = 0;
  run({ getElementById: () => button }, async () => ({ json: async () => ({ ready: false, error: "no engine" }) }),
    (fn) => { tick = fn; return 1; }, () => { stopped++; }, {}, (key) => key, (message) => shown.push(message));
  await tick();
  assert.deepEqual(shown, ["no engine"]);
  assert.equal(stopped, 1);
});

test("setup specs identify total memory and the model-cache filesystem", () => {
  assert.match(setupScript, /GiB/);
  assert.match(setupScript, /s\.diskPath/);
  assert.match(setupScript, /gemma-4-E4B-it-qat-GGUF:Q4_K_XL/);
});
