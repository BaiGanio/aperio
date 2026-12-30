import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { handleSwitchModel } from "../../../../lib/emitters/handlers/ws/switchModel.js";

const LOCAL = { name: "llamacpp", model: "qwen" };
const CLOUD = { provider: "deepseek", model: "deepseek-chat" };
const chat = () => [{ role: "user", content: "hi" }, { role: "assistant", content: "Dr. Ivanova" }];

function setup({ provider = LOCAL, messages = chat() } = {}) {
  const sent = [];
  const agent = { provider: { ...provider }, setProvider(next) { Object.assign(agent.provider, next); } };
  let newChats = 0;
  const deps = {
    agent, messages, sessionId: "no-such-session", send: (type, data) => sent.push({ type, ...data }),
    startNewChat: async () => { newChats++; messages.length = 0; },
  };
  return { sent, agent, messages, newChats: () => newChats, run: (data) => handleSwitchModel(data, deps) };
}

describe("switch from a local to a cloud model in a chat with answers", () => {
  test("asks first and changes nothing", async () => {
    const s = setup();
    assert.equal(await s.run(CLOUD), false);
    assert.deepEqual(s.sent, [{ type: "switch_needs_choice", ...CLOUD, current: LOCAL }]);
    assert.equal(s.agent.provider.name, "llamacpp");
  });

  test("an unknown answer counts as no answer", async () => {
    const s = setup();
    await s.run({ ...CLOUD, history: "whatever" });
    assert.equal(s.sent[0].type, "switch_needs_choice");
    assert.equal(s.agent.provider.name, "llamacpp");
  });

  test("new: switches, and the cloud model starts with an empty chat", async () => {
    const s = setup();
    assert.equal(await s.run({ ...CLOUD, history: "new" }), true);
    assert.equal(s.agent.provider.name, "deepseek");
    assert.equal(s.newChats(), 1);
    assert.deepEqual(s.messages, []);
  });

  test("keep: switches and keeps the chat", async () => {
    const s = setup();
    await s.run({ ...CLOUD, history: "keep" });
    assert.equal(s.agent.provider.name, "deepseek");
    assert.equal(s.newChats(), 0);
    assert.equal(s.messages.length, 2);
  });
});

describe("no question is needed", () => {
  for (const [name, options, target] of [
    ["when the chat has no answers yet", { messages: [{ role: "user", content: "hi" }] }, CLOUD],
    ["from one local model to another", {}, { provider: "llamacpp", model: "gemma" }],
    ["from cloud to local", { provider: { name: "deepseek", model: "x" } }, { provider: "llamacpp", model: "qwen" }],
    ["from one cloud model to another", { provider: { name: "anthropic", model: "x" } }, CLOUD],
  ]) {
    test(name, async () => {
      const s = setup(options);
      assert.equal(await s.run(target), true);
      assert.deepEqual(s.sent, []);
      assert.equal(s.agent.provider.name, target.provider);
    });
  }
});
