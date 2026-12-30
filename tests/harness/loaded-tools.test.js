import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAgent } from "../../lib/agent.js";
import { makeSinkEmitter } from "../../lib/emitters/sinkEmitter.js";
import { runWithPaths } from "../../lib/routes/paths.js";
import { createHarnessHostTools } from "./host-tools.js";
import { stubMcpTransport } from "./run-scenario.js";

async function setup(t, { toolAllowlist = null, alwaysSkill = false } = {}) {
  stubMcpTransport(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aperio-harness-loaded-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "skills", "forced-skill"), { recursive: true });
  fs.writeFileSync(path.join(root, "skills", "forced-skill", "SKILL.md"),
    "---\nname: forced-skill\ndescription: forced skill\nmetadata:\n  load: on-demand\n---\n\nFORCED-SKILL-BODY\n", "utf8");
  if (alwaysSkill) {
    fs.mkdirSync(path.join(root, "skills", "always-skill"), { recursive: true });
    fs.writeFileSync(path.join(root, "skills", "always-skill", "SKILL.md"),
      "---\nname: always-skill\ndescription: always skill\nmetadata:\n  load: always\n---\n\nALWAYS-SKILL-BODY\n", "utf8");
  }
  const scratchDir = path.join(root, "scratch");
  fs.mkdirSync(scratchDir, { recursive: true });

  const script = [];
  const conversation = { messages: null };
  const box = {};
  const loadTool = {
    name: "load_hidden", description: "Load hidden_tool for this conversation", core: true,
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    handler: async () => JSON.stringify(box.agent.loadTools(conversation.messages, ["hidden_tool"])),
  };
  box.agent = await createAgent({
    root,
    version: "1.0.0-harness",
    spec: { id: "loaded-tools-test-agent", toolAllowlist },
    providerConfig: { name: "mock", script },
    hostTools: [...createHarnessHostTools({ scratchDir }), loadTool],
  });

  async function runTurn(messages, userText, steps, opts = {}) {
    conversation.messages = messages;
    messages.push({ role: "user", content: userText });
    script.length = 0;
    script.push(...steps);
    const sink = makeSinkEmitter();
    await runWithPaths([root], [root], scratchDir, () =>
      box.agent.runAgentLoop(messages, sink.emitter, opts, () => null, () => {}));
    return sink.events;
  }

  return { agent: box.agent, runTurn, scratchDir };
}

const started = events => events.filter(e => e.type === "tool_start").map(e => e.name);
const skillNames = type => events => events.filter(e => e.type === type).map(e => e.skills.map(s => s.name ?? s));
const cards = skillNames("skills_matched");
const missing = skillNames("skills_not_found");
const refusals = events => events.filter(e => e.type === "tool_failure" && e.kind === "unofferedTool").length;

test("a tool loaded mid-turn is offered on the next pass of the same turn and on later turns", async (t) => {
  const { runTurn, scratchDir } = await setup(t);
  const messages = [];

  const first = await runTurn(messages, "Fetch the data for me.", [
    { tool: "hidden_tool", args: {} },
    { tool: "load_hidden", args: {} },
    { tool: "hidden_tool", args: {} },
    { text: "Done." },
  ]);
  assert.deepEqual(started(first), ["load_hidden", "hidden_tool"]);
  assert.equal(refusals(first), 1, "only the call before the load is refused");
  assert.ok(fs.existsSync(path.join(scratchDir, "hidden.txt")));

  const second = await runTurn(messages, "thanks", [
    { tool: "hidden_tool", args: { again: true } },
    { text: "Again." },
  ]);
  assert.deepEqual(started(second), ["hidden_tool"]);
  assert.equal(refusals(second), 0, "a loaded tool stays loaded on the next turn");
});

test("a tool loaded in one conversation is not offered in another conversation on the same agent", async (t) => {
  const { runTurn } = await setup(t);
  await runTurn([], "Fetch the data for me.", [
    { tool: "load_hidden", args: {} },
    { text: "Loaded." },
  ]);
  const other = await runTurn([], "Fetch the data for me.", [
    { tool: "hidden_tool", args: {} },
    { text: "Tried." },
  ]);
  assert.deepEqual(started(other), []);
  assert.equal(refusals(other), 1);
});

test("a load mid-turn keeps the skill the user forced for that turn", async (t) => {
  const { agent, runTurn } = await setup(t);
  const messages = [];
  const events = await runTurn(messages, "Fetch the data for me.", [
    { tool: "load_hidden", args: {} },
    { tool: "hidden_tool", args: {} },
    { text: "Done." },
  ], { forcedSkills: ["forced-skill"] });
  assert.deepEqual(started(events), ["load_hidden", "hidden_tool"]);
  const prompt = agent.getSystemPrompt("Fetch the data for me.", "en", "", messages);
  assert.match(prompt, /FORCED-SKILL-BODY/);
});

test("overlapping turns keep their own forced skill, skill card and missing-skill notice", async (t) => {
  const { runTurn } = await setup(t, { alwaysSkill: true });
  const steps = [{ text: "Done." }];
  const [first, second] = await Promise.all([
    runTurn([], "First chat.", steps, { forcedSkills: ["forced-skill", "no-such-skill"] }),
    runTurn([], "Second chat.", steps),
  ]);
  assert.deepEqual(cards(first), [["forced-skill", "always-skill"]]);
  assert.deepEqual(cards(second), [["always-skill"]]);
  assert.deepEqual(missing(first), [["no-such-skill"]]);
  assert.deepEqual(missing(second), []);
});

test("a forced skill ends with its turn, also when the same text is sent again", async (t) => {
  const { runTurn } = await setup(t);
  const messages = [];
  const steps = [{ text: "Done." }];
  const forced = await runTurn(messages, "Same text.", steps, { forcedSkills: ["forced-skill"] });
  messages.length = 0;
  const plain = await runTurn(messages, "Same text.", steps);
  messages.length = 0;
  const again = await runTurn(messages, "Same text.", steps, { forcedSkills: ["forced-skill"] });
  assert.deepEqual([forced, plain, again].map(cards), [[["forced-skill"]], [], [["forced-skill"]]]);
});

test("loadTools reports unknown names and loads only real tools", async (t) => {
  const { agent } = await setup(t);
  const messages = [];
  assert.deepEqual(agent.loadTools(messages, ["hidden_tool", "no_such_tool"]), { added: ["hidden_tool"], unknown: ["no_such_tool"] });
  assert.deepEqual(agent.loadTools(messages, ["hidden_tool"]), { added: [], unknown: [] });
});

test("the agent allowlist still wins: a tool outside it cannot be loaded or called", async (t) => {
  const { agent, runTurn } = await setup(t, { toolAllowlist: ["recall", "load_hidden", "fetch_data"] });
  assert.deepEqual(agent.loadTools([], ["hidden_tool"]), { added: [], unknown: ["hidden_tool"] });
  const events = await runTurn([], "Fetch the data for me.", [
    { tool: "load_hidden", args: {} },
    { tool: "hidden_tool", args: {} },
    { text: "Tried." },
  ]);
  assert.deepEqual(started(events), ["load_hidden"]);
  assert.equal(refusals(events), 1);
});
