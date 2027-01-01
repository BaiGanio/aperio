import "#require-box";
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { installMemfs } from "../../helpers/memfs.js";

// In-memory fs (zero real disk). Install before importing skills.js so its named
// fs bindings read from the in-RAM map. IMPORTANT: do NOT statically `import
// from "fs"` here — that would create the builtin fs ESM facade before the patch
// and leave skills.js unmocked. Use the patched handle the helper returns.
const mem = installMemfs({ root: "/mem/skills" });
const { loadSkillIndex, assembleSkillMd, writeOverlaySkill, deleteOverlaySkill, overlaySkillPath, isValidSkillSlug, parseFrontmatter, stripFrontmatter } = await import("../../../lib/workers/skills.js");
after(() => mem.restore());

const fs = mem.fs;
const sandbox = { root: mem.root };

describe("skills.js", () => {
  
  describe("loadSkillIndex", () => {
    test("returns empty array if directory does not exist", () => {
      const result = loadSkillIndex(join(sandbox.root, "ghost-folder"));
      assert.deepEqual(result, []);
    });

    test("recursively finds SKILL.md files and parses frontmatter", () => {
      const skillDir = join(sandbox.root, "skill-a");
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(join(skillDir, "SKILL.md"), 
        "---\nname: test-skill\ndescription: A test skill\n---\nBody content"
      );

      const index = loadSkillIndex(sandbox.root);
      assert.strictEqual(index.length, 1);
      assert.strictEqual(index[0].name, "test-skill");
      assert.strictEqual(index[0].description, "A test skill");
    });

    test("skips files without a name in frontmatter", () => {
      const badDir = join(sandbox.root, "bad-skill");
      fs.mkdirSync(badDir, { recursive: true });
      fs.writeFileSync(join(badDir, "SKILL.md"), "---\ndescription: no name\n---");

      const index = loadSkillIndex(sandbox.root);
      // Should still be 1 from the previous test (if run in same dir) or 0
      assert.ok(!index.find(s => s.description === "no name"));
    });

    test("silently skips unreadable skill files", () => {
      const lockDir = join(sandbox.root, "locked-skill");
      fs.mkdirSync(lockDir, { recursive: true });
      const p = join(lockDir, "SKILL.md");
      fs.writeFileSync(p, "---\nname: locked\n---");
      
      // Make it unreadable
      fs.chmodSync(p, 0o000);

      try {
        const index = loadSkillIndex(sandbox.root);
        assert.ok(!index.find(s => s.name === "locked"));
      } finally {
        // Restore so 'after' hook can delete it
        fs.chmodSync(p, 0o770);
      }
    });

  });
});

describe("skills.js — user overlay (UI editing)", () => {
  const overlay = join(sandbox.root, "overlay");

  describe("isValidSkillSlug / overlaySkillPath", () => {
    test("accepts kebab-case slugs, rejects traversal and junk", () => {
      assert.equal(isValidSkillSlug("my-skill-1"), true);
      for (const bad of ["../evil", "a/b", "..", "UPPER", "has space", "x".repeat(80), ""]) {
        assert.equal(isValidSkillSlug(bad), false, `should reject ${JSON.stringify(bad)}`);
        assert.throws(() => overlaySkillPath(overlay, bad), `path should reject ${JSON.stringify(bad)}`);
      }
    });
  });

  describe("assembleSkillMd", () => {
    test("round-trips through loadSkillIndex with fields intact", () => {
      writeOverlaySkill(overlay, {
        name: "round-trip", description: "Line one\nLine two",
        load: "always", body: "# Heading\n\nThe body.",
      });
      const s = loadSkillIndex(join(sandbox.root, "ghost"), overlay).find(x => x.name === "round-trip");
      assert.equal(s.load, "always");
      assert.equal(s.description, "Line one Line two");   // folded onto one line
      assert.equal(s.source, "user");
      assert.ok(s.content.includes("The body."));
    });
  });

  describe("a saved skill reloads with the same settings (F-R4-A10-3)", () => {
    const reload = (skill) => {
      const dir = join(sandbox.root, "reload");
      fs.rmSync(dir, { recursive: true, force: true });
      writeOverlaySkill(dir, skill);
      return loadSkillIndex(join(sandbox.root, "no-bundled-skills"), dir).find(s => s.name === skill.name);
    };

    test("with --- inside the description", () => {
      const skill = { name: "dashes", description: "Do A --- then B", load: "never", body: "Body.\n\n---\n\nMore." };
      const loaded = reload(skill);
      assert.equal(loaded.description, skill.description);
      assert.equal(loaded.load, "never");
    });

    test("with a line of only --- and an empty line in the description", () => {
      const loaded = reload({ name: "lines", description: "First\n---\n\nLast", load: "always", body: "Body." });
      assert.equal(loaded.description, "First --- Last");
      assert.equal(loaded.load, "always");
    });

    test("an old skill with a keywords line still loads, and the line is ignored", () => {
      const dir = join(sandbox.root, "old-skill");
      fs.mkdirSync(join(dir, "old"), { recursive: true });
      fs.writeFileSync(join(dir, "old", "SKILL.md"), "---\nname: old\ndescription: From before\nmetadata:\n  keywords: \"a, b\"\n  load: always\n---\nOld body");
      const [skill] = loadSkillIndex(join(sandbox.root, "no-bundled-skills"), dir);
      assert.deepEqual([skill.name, skill.description, skill.load, "keywords" in skill], ["old", "From before", "always", false]);
    });

    test("from a file with Windows line ends", () => {
      const text = assembleSkillMd({ name: "windows", description: "A --- B", load: "always", body: "Body." }).replaceAll("\n", "\r\n");
      assert.deepEqual(parseFrontmatter(text), { name: "windows", description: "A --- B", metadata: { load: "always" } });
      assert.equal(stripFrontmatter(text).trim(), "Body.");
    });
  });

  describe("overlay shadows bundled by name", () => {
    test("a user overlay overrides a same-named bundled skill and is restorable", () => {
      const bundled = join(sandbox.root, "bundled");
      fs.mkdirSync(join(bundled, "greeter"), { recursive: true });
      fs.writeFileSync(join(bundled, "greeter", "SKILL.md"),
        "---\nname: greeter\ndescription: shipped\nmetadata:\n  load: on-demand\n---\nshipped body");

      // before override
      let idx = loadSkillIndex(bundled, overlay);
      let g = idx.find(x => x.name === "greeter");
      assert.equal(g.source, "bundled");
      assert.equal(g.overridden, false);

      // override + disable
      writeOverlaySkill(overlay, { name: "greeter", description: "mine", load: "never", body: "my body" });
      idx = loadSkillIndex(bundled, overlay);
      g = idx.find(x => x.name === "greeter");
      assert.equal(g.source, "user");
      assert.equal(g.overridden, true);
      assert.equal(g.load, "never");
      assert.ok(g.content.includes("my body"));

      // restore drops the overlay → shipped reappears
      assert.equal(deleteOverlaySkill(overlay, "greeter"), true);
      g = loadSkillIndex(bundled, overlay).find(x => x.name === "greeter");
      assert.equal(g.source, "bundled");
      assert.equal(g.load, "on-demand");
    });
  });

});
