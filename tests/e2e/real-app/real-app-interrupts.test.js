// tests/e2e/real-app-interrupts.test.js
//
// Group G: file-write interrupt confirm/reject (plan e2e-coverage-expansion,
// Step WS-G). interruptService.create() is only ever invoked from
// mcp/tools/files/write.js's writeFileHandler — there's no other trigger path
// — so this group depends on WS-0's scripted MCP tool-call capability in
// tests/e2e/helpers/test-agent.js to produce a real interrupt row.
//
// needsWriteConfirm() only stashes a write when the turn is __tainted AND
// APERIO_BENCHMARK_RUN !== "1" — the shared fixture default (see
// real-app-helper.js) sets APERIO_BENCHMARK_RUN=1 so headless runs never
// deadlock, so this suite explicitly overrides it back to "0".

import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WebSocket } from "ws";
import { startRealApp, request } from "../helpers/real-app-helper.js";

// ─── WS-0 helper (mirrors real-app-persistence.test.js) ──────────────────────
async function callToolViaSentinel(fixture, toolName, args) {
  const ws = new WebSocket(`ws://127.0.0.1:${fixture.port}`);
  await new Promise((resolvePromise, reject) => {
    const tid = setTimeout(() => reject(new Error("WS didn't open")), 5_000);
    ws.on("open", () => { clearTimeout(tid); });
    ws.on("error", reject);
    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString());
      if (parsed.type === "session_created") resolvePromise();
    });
    ws.once("close", () => reject(new Error("WS closed during handshake")));
  });

  const text = await new Promise((resolvePromise, reject) => {
    const tid = setTimeout(() => reject(new Error("No stream_end within timeout")), 15_000);
    const handler = (raw) => {
      const parsed = JSON.parse(raw.toString());
      if (parsed.type === "stream_end") {
        clearTimeout(tid);
        ws.off("message", handler);
        resolvePromise(parsed.text ?? "");
      }
    };
    ws.on("message", handler);
    ws.send(JSON.stringify({
      type: "chat",
      text: `__e2e_call_tool__:${toolName}:${JSON.stringify(args)}`,
      turnId: `sentinel-${randomUUID().slice(0, 8)}`,
    }));
  });

  ws.close();
  return text;
}

let fixture;
let scratchRoot;

test("Interrupt tests", async (t) => {
  scratchRoot = mkdtempSync(join(tmpdir(), "aperio-interrupts-"));
  const dbPath = join(scratchRoot, "aperio-test.db");

  fixture = await startRealApp(t, {
    readyTimeout: 25_000,
    env: {
      APERIO_E2E_SKIP_BOOT: "0",
      APERIO_E2E_INJECT_AGENT: "1",
      DB_BACKEND: "sqlite",
      SQLITE_PATH: dbPath,
      AI_PROVIDER: "stub",
      EMBEDDING_PROVIDER: "none",
      APERIO_CODEGRAPH: "off",
      APERIO_DOCGRAPH: "off",
      IDLE_SHUTDOWN: "off",
      APERIO_CONFIG_PRECEDENCE: "env",
      // Confirmation is skipped entirely under benchmark mode (headless runs
      // have no user to answer) — this suite needs the real confirm path.
      APERIO_BENCHMARK_RUN: "0",
      APERIO_INTERRUPT_TTL_MS: "3000", // 3s TTL: long enough for G1-G3, short enough for G4 expiry test
    },
  });

  t.after(async () => {
    try { await fixture.stop(); } catch {}
    try { rmSync(scratchRoot, { recursive: true, force: true }); } catch {}
  });

  function targetPath(name) {
    return join(fixture.runtimeRoot, "var", "scratch", "e2e-interrupts", name);
  }

  await t.test("G1: file write triggers an interrupt", async () => {
    const path = targetPath(`e2e-write-${randomUUID().slice(0, 8)}.txt`);
    const resultText = await callToolViaSentinel(fixture, "write_file", {
      path,
      content: "hello from e2e",
      __tainted: true,
    });
    assert.match(resultText, /pending your confirmation/, `Write is stashed: ${resultText}`);
    assert.ok(!existsSync(path), "File not written yet");

    const listRes = await request(fixture, "/api/interrupts?status=pending");
    assert.equal(listRes.status, 200, "Interrupts list succeeds");
    const found = listRes.json.interrupts.find(i => i.arguments?.path === path);
    assert.ok(found, "Interrupt appears in the pending list");
    assert.equal(found.tool, "write_file", "Tool field is write_file");
    assert.equal(found.status, "pending", "Status is pending");
  });

  await t.test("G2: approve interrupt completes the write", async () => {
    const path = targetPath(`e2e-approve-${randomUUID().slice(0, 8)}.txt`);
    await callToolViaSentinel(fixture, "write_file", {
      path,
      content: "approved content",
      __tainted: true,
    });

    const listRes = await request(fixture, "/api/interrupts?status=pending");
    const interrupt = listRes.json.interrupts.find(i => i.arguments?.path === path);
    assert.ok(interrupt, "Interrupt exists before decision");

    const decisionRes = await request(fixture, `/api/interrupts/${interrupt.id}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Aperio-Client": "e2e" },
      body: JSON.stringify({ decision: "approve" }),
    });
    assert.equal(decisionRes.status, 200, "Decision succeeds");

    assert.ok(existsSync(path), "File now exists on disk");
    assert.equal(readFileSync(path, "utf8"), "approved content", "Content matches");

    // Edge: approve an unknown ID → 404
    const badDecision = await request(fixture, "/api/interrupts/does-not-exist/decision", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Aperio-Client": "e2e" },
      body: JSON.stringify({ decision: "approve" }),
    });
    assert.equal(badDecision.status, 404, "Unknown interrupt ID returns 404");
  });

  await t.test("G2b: approving over the socket continues the agent in the same session", async () => {
    const path = targetPath(`e2e-continue-${randomUUID().slice(0, 8)}.txt`);
    const ws = new WebSocket(`ws://127.0.0.1:${fixture.port}`);
    const frames = [];
    ws.on("message", (raw) => frames.push(JSON.parse(raw.toString())));
    t.after(() => ws.close());
    const until = async (check, label, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = frames.find(check);
        if (hit) return hit;
        await new Promise(r => setTimeout(r, 20));
      }
      throw new Error(`Timeout waiting for ${label}; saw: ${frames.map(f => f.type).join(", ")}`);
    };
    await until(f => f.type === "session_created", "session_created");

    ws.send(JSON.stringify({
      type: "chat",
      text: `__e2e_call_tool__:write_file:${JSON.stringify({ path, content: "continued", __tainted: true })}`,
      turnId: "g2b-propose",
    }));
    await until(f => f.type === "turn_complete" && f.turnId === "g2b-propose", "the proposing turn");
    const listRes = await request(fixture, "/api/interrupts?status=pending");
    const interrupt = listRes.json.interrupts.find(i => i.arguments?.path === path);
    assert.ok(interrupt, "the write is pending");

    const from = frames.length;
    ws.send(JSON.stringify({ type: "interrupt_decision", id: interrupt.id, decision: "approve" }));
    await until(f => frames.indexOf(f) >= from && f.type === "turn_complete", "the continuation turn");

    const after = frames.slice(from);
    assert.equal(readFileSync(path, "utf8"), "continued", "the approved write ran");
    const continued = after.find(f => f.type === "stream_end" && /approved the pending `write_file` action/.test(f.text ?? ""));
    assert.ok(continued, `the agent ran a continuation turn: ${JSON.stringify(after.map(f => f.type))}`);
    assert.equal(after.filter(f => f.type === "turn_complete").length, 1, "one decision ends in exactly one turn_complete");
  });

  await t.test("G3: reject interrupt discards the write", async () => {
    const path = targetPath(`e2e-reject-${randomUUID().slice(0, 8)}.txt`);
    await callToolViaSentinel(fixture, "write_file", {
      path,
      content: "should never land",
      __tainted: true,
    });

    const listRes = await request(fixture, "/api/interrupts?status=pending");
    const interrupt = listRes.json.interrupts.find(i => i.arguments?.path === path);
    assert.ok(interrupt, "Interrupt exists before decision");

    const decisionRes = await request(fixture, `/api/interrupts/${interrupt.id}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Aperio-Client": "e2e" },
      body: JSON.stringify({ decision: "reject" }),
    });
    assert.equal(decisionRes.status, 200, "Decision succeeds");
    assert.ok(!existsSync(path), "File was never written");

    // Edge: reject an unknown ID → 404
    const badDecision = await request(fixture, "/api/interrupts/does-not-exist/decision", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Aperio-Client": "e2e" },
      body: JSON.stringify({ decision: "reject" }),
    });
    assert.equal(badDecision.status, 404, "Unknown interrupt ID returns 404");
  });

  await t.test("G4: expired interrupt cannot be approved", async () => {
    const path = targetPath(`e2e-expired-${randomUUID().slice(0, 8)}.txt`);
    const resultText = await callToolViaSentinel(fixture, "write_file", {
      path,
      content: "will expire",
      __tainted: true,
    });

    // Parse the interrupt token from the WS result (proposeWrite outputs "Token: ...")
    const tokenMatch = resultText.match(/Token: (\S+)/);
    assert.ok(tokenMatch, `Token found in result: ${resultText}`);
    const token = tokenMatch[1];

    // Wait long enough for the 3s TTL to expire (with margin)
    await new Promise(r => setTimeout(r, 3100));

    // Try to approve the expired interrupt
    const decisionRes = await request(fixture, `/api/interrupts/${token}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Aperio-Client": "e2e" },
      body: JSON.stringify({ decision: "approve" }),
    });
    assert.equal(decisionRes.status, 200, "Decision succeeds with expired message");
    assert.match(decisionRes.json.result, /expired/i, "Response indicates token has expired");
    assert.ok(!existsSync(path), "File was never written");
  });
});
