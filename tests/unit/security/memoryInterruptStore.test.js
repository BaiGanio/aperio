import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { makeMemoryInterruptStore, interruptStoreFor } from "../../../lib/security/memoryInterruptStore.js";

const past = (ms) => new Date(Date.now() - ms).toISOString();
const future = (ms) => new Date(Date.now() + ms).toISOString();

function input(id, expiresAt) {
  return { id, toolName: "write_file", digest: "d", allowedDecisions: ["approve", "reject"], expiresAt };
}

describe("memory interrupt store", () => {
  test("expiring drops expired rows instead of keeping them", async () => {
    const store = makeMemoryInterruptStore();
    await store.createAgentInterrupt(input("live", future(60_000)));
    await store.createAgentInterrupt(input("old", past(1000)));
    assert.equal(await store.expireAgentInterrupts(), 1);
    assert.equal(store.size, 1);
    assert.equal(await store.getAgentInterrupt("old"), null);
    assert.equal((await store.getAgentInterrupt("live")).status, "pending");
  });

  test("N + 1 rows past their deadline leave only the live row", async () => {
    const store = makeMemoryInterruptStore();
    const n = 50;
    for (let i = 0; i < n; i++) {
      await store.createAgentInterrupt(input(`done-${i}`, past(1000)));
      await store.updateAgentInterruptStatus(`done-${i}`, i % 2 ? "executed" : "rejected");
    }
    await store.createAgentInterrupt(input("live", future(60_000)));
    assert.equal(store.size, 1);
  });

  test("a claimed row stays until it completes", async () => {
    const store = makeMemoryInterruptStore();
    await store.createAgentInterrupt(input("busy", future(60_000)));
    await store.decideAgentInterrupt("busy", { decision: "approve", status: "approved" });
    await store.claimAgentInterrupt("busy", { claimId: "c" });
    await store.expireAgentInterrupts(future(120_000));
    assert.equal((await store.getAgentInterrupt("busy")).status, "claimed");
  });

  test("interruptStoreFor uses the real store when it has the interrupt methods", () => {
    const real = { createAgentInterrupt() {}, decideAgentInterrupt() {}, claimAgentInterrupt() {} };
    assert.equal(interruptStoreFor({ store: real }), real);
    const fallback = interruptStoreFor({ store: {} });
    assert.equal(interruptStoreFor({}), fallback);
    assert.equal(typeof fallback.createAgentInterrupt, "function");
  });
});
