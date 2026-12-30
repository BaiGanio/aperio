import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { runRoundTable } from "../../../lib/workers/roundtable.js";
import { restore } from "../../../lib/privacy/redact.js";

const TOKEN = "«0f0e0d0c-0b0a-4908-8706-050403020100_0_EMAIL_0»";
const EMAIL = "alice@example.com";

function agent(name, replies, seen, { recalls = false } = {}) {
  return {
    provider: { name, model: name },
    runAgentLoop: async (messages, _emitter, { redactionMap }) => {
      seen.push(messages.at(-1).content);
      if (recalls) redactionMap.set(TOKEN, EMAIL);
      const raw = replies.shift() ?? "My manifesto.";
      messages.push({ role: "assistant", content: raw });
      return restore(raw, redactionMap);
    },
  };
}

async function discuss(primaryReplies, verifierReplies, maxRounds) {
  const seen = [];
  const events = [];
  const sharedTranscript = [{ role: "user", content: "What is the mail?" }];
  const result = await runRoundTable({
    primary: agent("primary", primaryReplies, seen, { recalls: true }),
    verifier: agent("verifier", verifierReplies, seen),
    userText: "What is the mail?",
    sharedTranscript,
    ws: { readyState: 1, OPEN: 1, send: (raw) => events.push(JSON.parse(raw)) },
    maxRounds,
  });
  return { seen, events, result, shared: sharedTranscript.at(-1) };
}

describe("round-table in redact mode (F-R4-A09-5)", () => {
  test("no model and no shared content gets the real value, but the user sees it", async () => {
    const { seen, events, result, shared } = await discuss([`It is ${TOKEN}.`], [`AGREED: It is ${TOKEN}.`], 3);
    assert.ok(!JSON.stringify(seen).includes(EMAIL));
    assert.ok(seen[1].includes(TOKEN));
    assert.equal(result.text, `It is ${EMAIL}.`);
    assert.equal(events.find((e) => e.type === "roundtable_agreed").text, `It is ${EMAIL}.`);
    assert.equal(shared.content, `It is ${TOKEN}.`);
    assert.equal(shared._redactedDisplayText, `It is ${EMAIL}.`);
  });

  test("the same holds in later rounds and with no agreement", async () => {
    const { seen, events, shared } = await discuss(
      [`A1 ${TOKEN}`, `A2 ${TOKEN}`], [`B1 ${TOKEN}`, `B2 ${TOKEN}`], 2,
    );
    assert.ok(seen.length >= 4);
    assert.ok(!JSON.stringify(seen).includes(EMAIL));
    assert.ok(!shared.content.includes(EMAIL));
    assert.ok(shared._redactedDisplayText.includes(EMAIL));
    assert.ok(events.find((e) => e.type === "roundtable_no_agreement").positions.every((p) => p.text.includes(EMAIL)));
  });
});
