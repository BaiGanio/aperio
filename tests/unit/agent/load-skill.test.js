import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  loadableSkills, formatSkillList, findSkills, formatLoadSkillResult, createLoadSkillTool, LOAD_SKILL_NAME,
} from "../../../lib/agent/host-tools/load-skill.js";
import { skillScriptTools } from "../../../lib/workers/skills.js";

const index = [
  { name: "pdf", load: "on-demand", description: "Read and make PDF files. Use for any .pdf work.", content: "Run `node make.js`." },
  { name: "Docx", load: "on-demand", description: "x".repeat(300), content: "Run `python build.py`." },
  { name: "agent-conduct", load: "always", description: "Always on.", content: "be nice" },
  { name: "retired", load: "never", description: "Gone.", content: "old" },
];

describe("skill list", () => {
  test("lists only skills the model may load: not always-on, not disabled", () => {
    assert.deepEqual(loadableSkills(index).map(s => s.name), ["pdf", "Docx"]);
  });

  test("shows each skill's first sentence, cut to a short line", () => {
    const text = formatSkillList(loadableSkills(index));
    assert.match(text, /load_skill/);
    assert.match(text, /- pdf: Read and make PDF files\.\n/);
    const docxLine = text.split("\n").find(line => line.startsWith("- Docx:"));
    assert.ok(docxLine.length <= "- Docx: ".length + 160);
    assert.ok(docxLine.endsWith("…"));
  });

  test("no loadable skills means no list", () => {
    assert.equal(formatSkillList([]), "");
  });
});

describe("findSkills", () => {
  test("finds names case-insensitively, several at once, without repeats", () => {
    const { found, missing } = findSkills("pdf, docx pdf", index);
    assert.deepEqual(found.map(s => s.name), ["pdf", "Docx"]);
    assert.deepEqual(missing, []);
  });

  test("a disabled or unknown skill cannot be found", () => {
    const { found, missing } = findSkills("retired nope", index);
    assert.deepEqual(found, []);
    assert.deepEqual(missing, ["retired", "nope"]);
  });
});

test("formatLoadSkillResult returns the instructions, the loaded tools, and what was missing", () => {
  const text = formatLoadSkillResult({
    loaded: [{ name: "pdf", content: "PDF BODY" }], missing: ["nope"], toolNames: ["run_node_script"], available: ["pdf", "docx"],
  });
  assert.match(text, /Skill "pdf" loaded\. Follow these instructions for this task:\n\nPDF BODY/);
  assert.match(text, /Tools loaded with this skill: run_node_script\./);
  assert.match(text, /❌ No skill named "nope"\. Available skills: pdf, docx\./);
});

test("the file list for providers that read files themselves shows each skill's path", () => {
  const text = formatSkillList([{ name: "pdf", description: "Read PDFs.", path: "/skills/pdf/SKILL.md" }], { withPaths: true });
  assert.match(text, /read its SKILL\.md file/);
  assert.match(text, /- pdf: Read PDFs\. \[\/skills\/pdf\/SKILL\.md\]/);
  assert.doesNotMatch(text, /load_skill/);
});

test("skillScriptTools finds the script tools a skill's text uses", () => {
  assert.deepEqual(skillScriptTools(index[0]), ["run_node_script"]);
  assert.deepEqual(skillScriptTools(index[1]), ["run_python_script"]);
  assert.deepEqual(skillScriptTools({ content: "no scripts" }), []);
  assert.deepEqual(skillScriptTools(undefined), []);
});

test("the host tool passes its arguments and the turn context to the runner", async () => {
  const tool = createLoadSkillTool((args, context) => ({ args, context }));
  assert.equal(tool.name, LOAD_SKILL_NAME);
  assert.deepEqual(tool.inputSchema.required, ["name"]);
  assert.deepEqual(await tool.handler({ name: "pdf" }, { messages: [] }), { args: { name: "pdf" }, context: { messages: [] } });
  assert.deepEqual(await tool.handler(undefined, undefined), { args: {}, context: {} });
});
