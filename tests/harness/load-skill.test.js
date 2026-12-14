import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAgent } from "../../lib/agent.js";
import { makeSinkEmitter } from "../../lib/emitters/sinkEmitter.js";
import { runWithPaths } from "../../lib/routes/paths.js";
import { TURN_CONTEXT } from "../../lib/agent/user-turn.js";
import { createHarnessHostTools } from "./host-tools.js";
import { stubMcpTransport } from "./run-scenario.js";

function writeSkill(root, name, { load = "on-demand", dependsOn = null, description = `${name} skill.`, body }) {
  fs.mkdirSync(path.join(root, "skills", name), { recursive: true });
  const lines = ["---", `name: ${name}`, `description: ${description}`, "metadata:", `  load: ${load}`];
  if (dependsOn) lines.push(`  depends-on: ${dependsOn}`);
  lines.push("---", "", body);
  fs.writeFileSync(path.join(root, "skills", name, "SKILL.md"), lines.join("\n"), "utf8");
}

async function setup(t) {
  stubMcpTransport(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aperio-harness-loadskill-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scratchDir = path.join(root, "scratch");
  fs.mkdirSync(scratchDir, { recursive: true });
  writeSkill(root, "widget-helper", { description: "Build widgets. Long tail text.", body: "WIDGET BODY: run `node widget.js` to build it." });
  writeSkill(root, "base-skill", { body: "BASE BODY" });
  writeSkill(root, "child-skill", { dependsOn: "base-skill", body: "CHILD BODY" });
  writeSkill(root, "retired-skill", { load: "never", body: "RETIRED BODY" });
  writeSkill(root, "always-skill", { load: "always", body: "ALWAYS BODY" });

  const script = [];
  const scriptTool = {
    name: "run_node_script", description: "Run a node script",
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    handler: async () => "script ran",
  };
  const agent = await createAgent({
    root,
    version: "1.0.0-harness",
    providerConfig: { name: "mock", script },
    hostTools: [...createHarnessHostTools({ scratchDir }), scriptTool],
  });

  async function runTurn(messages, userText, steps) {
    messages.push({ role: "user", content: userText });
    script.length = 0;
    script.push(...steps);
    const sink = makeSinkEmitter();
    await runWithPaths([root], [root], scratchDir, () =>
      agent.runAgentLoop(messages, sink.emitter, {}, () => null, () => {}));
    return sink.events;
  }

  return { agent, runTurn };
}

const started = events => events.filter(e => e.type === "tool_start").map(e => e.name);
const resultOf = (messages, id) => String(messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
  .find(b => b.type === "tool_result" && b.tool_use_id === id)?.content ?? "");

describe("load_skill — skills arrive as tool results, not in the system prompt", () => {
  test("the system prompt lists loadable skills by name only; always-on skills stay in full; disabled ones are hidden", async (t) => {
    const { agent } = await setup(t);
    const prompt = agent.getSystemPrompt("please use the widget helper", "en", "", [{ role: "user", content: "please use the widget helper" }]);
    assert.match(prompt, /SKILLS:[\s\S]*- widget-helper: Build widgets\./);
    assert.match(prompt, /- child-skill:/);
    assert.match(prompt, /ALWAYS BODY/);
    assert.doesNotMatch(prompt, /WIDGET BODY/);
    assert.doesNotMatch(prompt, /retired-skill/);
    assert.doesNotMatch(prompt, /- always-skill:/);
  });

  test("a matching message gets a hint on its own turn, and no skill is injected", async (t) => {
    const { runTurn } = await setup(t);
    const messages = [];
    const events = await runTurn(messages, "please use the widget helper", [{ text: "ok" }]);
    assert.match(messages[0][TURN_CONTEXT] ?? "", /Skills that may fit this request: widget-helper\./);
    const card = events.find(e => e.type === "skills_matched");
    assert.deepEqual(card?.skills.map(s => s.name) ?? [], ["always-skill"]);
  });

  test("a message that fits no skill gets no hint", async (t) => {
    const { runTurn } = await setup(t);
    const messages = [];
    await runTurn(messages, "hello there", [{ text: "hi" }]);
    assert.doesNotMatch(messages[0][TURN_CONTEXT] ?? "", /Skills that may fit/);
  });

  test("load_skill returns the instructions with their dependency, and loads the script tools the skill needs", async (t) => {
    const { runTurn } = await setup(t);
    const messages = [];
    const events = await runTurn(messages, "build a widget", [
      { tool: "run_node_script", args: {} },
      { tool: "load_skill", args: { name: "widget-helper, child-skill" } },
      { tool: "run_node_script", args: { again: true } },
      { text: "Built." },
    ]);
    assert.deepEqual(started(events), ["load_skill", "run_node_script"]);
    const loaded = resultOf(messages, "mock_tool_2");
    assert.match(loaded, /Skill "widget-helper" loaded[\s\S]*WIDGET BODY/);
    assert.match(loaded, /Skill "child-skill" loaded[\s\S]*BASE BODY[\s\S]*CHILD BODY/);
    assert.match(loaded, /Tools loaded with this skill: run_node_script\./);

    const cards = events.filter(e => e.type === "skills_matched");
    const loadCard = cards.find(card => card.skills.some(s => s.name === "widget-helper"));
    assert.ok(loadCard, "loading a skill shows it on the skill card");
    assert.deepEqual(loadCard.skills.map(s => s.name), ["widget-helper", "child-skill"]);
    const child = loadCard.skills.find(s => s.name === "child-skill");
    assert.ok(child.tokens > 0 && child.bytes >= Buffer.byteLength("BASE BODY\n\n---\n\nCHILD BODY"), "the card counts the dependency text the model received");
    assert.equal(loadCard.turn, 1);
  });

  test("a load that finds no skill shows no card", async (t) => {
    const { runTurn } = await setup(t);
    const events = await runTurn([], "load it", [
      { tool: "load_skill", args: { name: "nope" } },
      { text: "No." },
    ]);
    assert.ok(!events.some(e => e.type === "skills_matched" && e.skills.some(s => s.name !== "always-skill")));
  });

  test("a disabled skill cannot be loaded", async (t) => {
    const { runTurn } = await setup(t);
    const messages = [];
    await runTurn(messages, "load it", [
      { tool: "load_skill", args: { name: "retired-skill" } },
      { text: "No." },
    ]);
    const text = resultOf(messages, "mock_tool_1");
    assert.match(text, /❌ No skill named "retired-skill"/);
    assert.doesNotMatch(text, /RETIRED BODY/);
  });

  test("/skill still forces a skill into the prompt at once", async (t) => {
    const { agent } = await setup(t);
    const text = "/skill widget-helper do it";
    const prompt = agent.getSystemPrompt(text, "en", "", [{ role: "user", content: text }]);
    assert.match(prompt, /WIDGET BODY/);
  });
});
