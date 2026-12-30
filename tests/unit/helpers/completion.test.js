import "#require-box";
import { describe, test, mock } from "node:test";
import assert from "node:assert/strict";

import { complete, completeWithCodex } from "../../../lib/helpers/completion.js";
import { backgroundSlotFields, LLAMACPP_BACKGROUND_SLOT, LLAMACPP_CHAT_SLOT } from "../../../lib/helpers/llamacpp/constants.js";

describe("background completions on llama.cpp", () => {
  test("go to the background slot, never the chat slot", () => {
    assert.notEqual(LLAMACPP_BACKGROUND_SLOT, LLAMACPP_CHAT_SLOT);
    assert.deepEqual(backgroundSlotFields("llamacpp"), { id_slot: LLAMACPP_BACKGROUND_SLOT });
    assert.deepEqual(backgroundSlotFields("deepseek"), {});
  });

  test("complete() sends id_slot to llama.cpp", async (t) => {
    const saved = { AI_PROVIDER: process.env.AI_PROVIDER, LLAMACPP_MODEL: process.env.LLAMACPP_MODEL };
    t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
    process.env.AI_PROVIDER = "llamacpp";
    process.env.LLAMACPP_MODEL = "test/model-GGUF:Q4_K_M";
    let body = null;
    t.mock.method(globalThis, "fetch", async (_url, opts) => {
      body = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ choices: [{ message: { content: "[]" } }] }) };
    });
    assert.equal(await complete([{ role: "user", content: "x" }]), "[]");
    assert.equal(body.id_slot, LLAMACPP_BACKGROUND_SLOT);
  });

  test("complete() waits for a running chat turn before it calls llama.cpp", async (t) => {
    const { holdBackgroundJobs } = await import("../../../lib/helpers/llamacpp/chatActivity.js");
    const saved = { AI_PROVIDER: process.env.AI_PROVIDER, LLAMACPP_MODEL: process.env.LLAMACPP_MODEL };
    t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
    process.env.AI_PROVIDER = "llamacpp";
    process.env.LLAMACPP_MODEL = "test/model-GGUF:Q4_K_M";
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
      calls++;
      return { ok: true, json: async () => ({ choices: [{ message: { content: "ok" } }] }) };
    });
    const release = holdBackgroundJobs();
    const pending = complete([{ role: "user", content: "x" }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 0, "no call while the chat turn runs");
    release();
    assert.equal(await pending, "ok");
    assert.equal(calls, 1);
  });
});

describe("completeWithCodex", () => {
  test("runs an ephemeral read-only completion and returns the final message", async () => {
    const exec = mock.fn(async () => ({
      stdout: [
        JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Background result" } }),
        JSON.stringify({ type: "turn.completed", usage: {} }),
      ].join("\n"),
      stderr: "",
    }));

    const result = await completeWithCodex(
      [{ role: "user", content: "Summarize this" }],
      { model: "gpt-5.5" },
      { exec, cwd: "/tmp/project" },
    );

    assert.equal(result, "Background result");
    const [command, args, options] = exec.mock.calls[0].arguments;
    assert.equal(command, "codex");
    assert.ok(args.includes("--ephemeral"));
    assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
    assert.equal(options.cwd, "/tmp/project");
  });

  test("surfaces failed and empty Codex turns", async () => {
    await assert.rejects(
      completeWithCodex(
        [{ role: "user", content: "Summarize" }],
        { model: "gpt-5.5" },
        {
          exec: async () => ({
            stdout: JSON.stringify({ type: "turn.failed", error: { message: "auth failed" } }),
          }),
        },
      ),
      /Codex completion failed: auth failed/,
    );

    await assert.rejects(
      completeWithCodex(
        [{ role: "user", content: "Summarize" }],
        { model: "gpt-5.5" },
        { exec: async () => ({ stdout: JSON.stringify({ type: "turn.completed" }) }) },
      ),
      /without a final response/,
    );
  });
});
