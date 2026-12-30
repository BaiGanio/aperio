import { enabledSkills } from "../../workers/skills.js";

export const LOAD_SKILL_NAME = "load_skill";

const MAX_DESCRIPTION_CHARS = 110;

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "The skill name from the SKILLS list. Give more than one name separated by commas to load several.",
    },
  },
  required: ["name"],
};

export function loadableSkills(index) {
  return enabledSkills(index).filter(skill => skill.load !== "always");
}

function shortDescription(text = "") {
  const line = String(text).replace(/\s+/g, " ").trim().replace(/^"/, "").replace(/^(Use this skill|This skill)\s+/i, "").replace(/^./, c => c.toUpperCase());
  const end = line.search(/[.!?](\s|$)/);
  const sentence = end >= 0 ? line.slice(0, end + 1) : line;
  return sentence.length > MAX_DESCRIPTION_CHARS ? `${sentence.slice(0, MAX_DESCRIPTION_CHARS - 1)}…` : sentence;
}

const LOAD_SKILL_INTRO = "SKILLS: each skill below holds step-by-step instructions for one kind of task. Before you start a task that a skill covers, call load_skill with its name and follow what it returns.";
const READ_SKILL_INTRO = "SKILLS: each skill below holds step-by-step instructions for one kind of task. Before you start a task that a skill covers, read its SKILL.md file (the path in brackets) and follow it.";

export function formatSkillList(skills, { withPaths = false } = {}) {
  if (!skills.length) return "";
  return [
    withPaths ? READ_SKILL_INTRO : LOAD_SKILL_INTRO,
    ...skills.map(skill => `- ${skill.name}: ${shortDescription(skill.description)}${withPaths && skill.path ? ` [${skill.path}]` : ""}`),
  ].join("\n");
}

export function findSkills(query, index) {
  const wanted = String(query ?? "").split(/[\s,]+/).map(name => name.trim().toLowerCase()).filter(Boolean);
  const found = [];
  const missing = [];
  const skills = enabledSkills(index);
  for (const name of [...new Set(wanted)]) {
    const skill = skills.find(s => s.name.toLowerCase() === name);
    if (skill) found.push(skill);
    else missing.push(name);
  }
  return { found, missing };
}

export function formatLoadSkillResult({ loaded, missing, toolNames, available }) {
  const parts = [];
  for (const { name, content } of loaded) {
    parts.push(`Skill "${name}" loaded. Follow these instructions for this task:\n\n${content}`);
  }
  if (toolNames.length) parts.push(`Tools loaded with this skill: ${toolNames.join(", ")}.`);
  if (missing.length) {
    parts.push(`❌ No skill named ${missing.map(name => `"${name}"`).join(", ")}. Available skills: ${available.join(", ")}.`);
  }
  return parts.join("\n\n---\n\n");
}

export function createLoadSkillTool(run) {
  return {
    name: LOAD_SKILL_NAME,
    description: "Read a skill's full instructions. Give a skill name from the SKILLS list. Call it before you start a task the skill covers.",
    inputSchema: INPUT_SCHEMA,
    handler: (args, context) => run(args ?? {}, context ?? {}),
  };
}
