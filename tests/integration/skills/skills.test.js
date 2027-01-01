import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

import { loadSkillIndex } from "../../../lib/workers/skills.js";

const __dirname  = dirname(fileURLToPath(import.meta.url));
const ROOT       = resolve(__dirname, "..", "..", "..");
const SKILLS_DIR = resolve(ROOT, "skills");

const SKILL_FIXTURES = {
  "reasoning-planning": { requiredContent: ["When to Use"] },
  "coding-standards": { requiredContent: ["camelCase", "PascalCase", "UPPER_SNAKE_CASE", "error handling"] },
};

function loadIndex() {
  return loadSkillIndex(SKILLS_DIR);
}

function discoverSkillNames() {
  if (!existsSync(SKILLS_DIR)) return [];
  return readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(resolve(SKILLS_DIR, d.name, "SKILL.md")))
    .map(d => d.name);
}

describe("skill discovery", () => {
  test("skills directory exists", () => {
    assert.ok(existsSync(SKILLS_DIR), `Expected skills dir at ${SKILLS_DIR}`);
  });

  test("loadSkillIndex returns at least one skill", () => {
    const index = loadIndex();
    assert.ok(index.length > 0, "No skills found — create at least one skill folder");
  });

  test("every discovered folder appears in the loaded index", () => {
    const folderNames = discoverSkillNames();
    const indexNames  = loadIndex().map(s => s.name);
    for (const name of folderNames) {
      assert.ok(indexNames.includes(name), `Skill folder "${name}" not found in index`);
    }
  });
});

describe("skill structure", () => {
  const index = loadIndex();

  for (const skill of index) {
    describe(skill.name, () => {
      test("has a non-empty name", () => {
        assert.ok(skill.name?.trim().length > 0);
      });

      test("has a description", () => {
        assert.ok(skill.description?.trim().length > 0,
          `Skill "${skill.name}" is missing a description`);
      });

      test("has non-empty content", () => {
        assert.ok(skill.content?.length > 0,
          `Skill "${skill.name}" SKILL.md is empty`);
      });

      test("SKILL.md file exists on disk", () => {
        assert.ok(existsSync(skill.path),
          `SKILL.md not found at ${skill.path}`);
      });
    });
  }
});

describe("skill content", () => {
  const index = loadIndex();

  test("pptx creation requires a workspace builder before execution", () => {
    const content = index.find(s => s.name === "pptx")?.content ?? "";
    assert.match(content, /always starts with `write_file`, not `run_node_script`/i);
    assert.match(content, /never create or overwrite files under `skills\/`/i);
  });

  for (const [skillName, fixture] of Object.entries(SKILL_FIXTURES)) {
    describe(skillName, () => {
      const skill = index.find(s => s.name === skillName);

      test("skill exists in index", () => {
        assert.ok(skill, `Skill "${skillName}" not found — add it or remove its fixture entry`);
      });

      for (const term of fixture.requiredContent) {
        test(`contains: "${term}"`, () => {
          assert.ok(skill, `Skill "${skillName}" not loaded`);
          assert.ok(
            skill.content.toLowerCase().includes(term.toLowerCase()),
            `"${term}" not found in ${skillName}/SKILL.md`,
          );
        });
      }
    });
  }
});

describe("system_prompt.md", () => {
  const PROMPT_PATH = resolve(ROOT, "id", "whoami.md");

  test("file exists", () => {
    assert.ok(existsSync(PROMPT_PATH), `whoami.md not found at ${PROMPT_PATH}`);
  });

  test("has substantial content (>100 chars)", () => {
    const content = readFileSync(PROMPT_PATH, "utf-8");
    assert.ok(content.trim().length > 100, "whoami.md appears to be empty or too short");
  });

  test("references coding-standards skill", () => {
    const content = readFileSync(PROMPT_PATH, "utf-8");
    assert.ok(content.includes("coding-standards"),
      "whoami.md should delegate to the coding-standards skill, not inline rules");
  });

  test("does not inline naming conventions (clean separation of concerns)", () => {
    const content = readFileSync(PROMPT_PATH, "utf-8");
    const inlined = ["camelCase", "PascalCase", "UPPER_SNAKE_CASE"].filter(t =>
      content.includes(t)
    );
    assert.equal(inlined.length, 0,
      `whoami.md inline naming rules that belong in coding-standards: ${inlined.join(", ")}`);
  });
});
