// tests/unit/agent/turn-planner.test.js
//
// Coverage for lib/agent/turn-planner.js's planTurnTools() — extracted from
// lib/agent/index.js's ensureTurn() (issue #307 Phase 5a). Uses the real
// loadSkillIndex() against a temp skills/ dir (not a hand-built fixture) so
// this test exercises the real skill loader/matcher instead of guessing at
// their internal object shape or scoring thresholds.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { loadSkillIndex } from "../../../lib/workers/skills.js";
import { planTurnTools } from "../../../lib/agent/turn-planner.js";
import { capToolsForWindow, SYNTHETIC_USER } from "../../../lib/agent/tool-profiles.js";

let root, skillIndex;

function writeSkill(name, { load = "on-demand", dependsOn = null, content = "Do the thing.", at = root } = {}) {
  fs.mkdirSync(path.join(at, "skills", name), { recursive: true });
  const lines = ["---", `name: ${name}`, `description: ${name} skill`, "metadata:", `  load: ${load}`];
  if (dependsOn) lines.push(`  depends-on: ${dependsOn}`);
  lines.push("---", "", content);
  fs.writeFileSync(path.join(at, "skills", name, "SKILL.md"), lines.join("\n"), "utf8");
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "aperio-turn-planner-"));
  writeSkill("always-on-skill", { load: "always" });
  // A name that appears verbatim in the test's user text so matchSkills'
  // direct-name-match path (score: Infinity) fires deterministically,
  // independent of the keyword-scoring threshold.
  writeSkill("widget-helper", { load: "on-demand" });
  writeSkill("forced-only-skill", { load: "on-demand" });
  skillIndex = loadSkillIndex(path.join(root, "skills"), path.join(root, "var", "skills"), []);
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("planTurnTools — skills (forced > always-on; keyword matches are only suggested)", () => {
  test("injects forced then always-on skills, and only suggests a keyword match", () => {
    const result = planTurnTools([], "please use the widget helper on this", {
      turnNum: 2, skillIndex, shellAllowed: true, pendingForcedSkillNames: ["forced-only-skill"],
    });
    assert.deepStrictEqual(result.skills.map(s => s.name), ["forced-only-skill", "always-on-skill"]);
    assert.deepStrictEqual(result.matchedSkills.map(s => s.name), ["widget-helper"]);
  });

  test("a forced skill is not suggested again", () => {
    const result = planTurnTools([], "please use the widget helper on this", {
      turnNum: 2, skillIndex, shellAllowed: true, pendingForcedSkillNames: ["widget-helper"],
    });
    assert.deepStrictEqual(result.skills.map(s => s.name), ["widget-helper", "always-on-skill"]);
    assert.deepStrictEqual(result.matchedSkills, []);
  });

  test("a forced skill name not present in the index is reported in notFound, not in skills", () => {
    const result = planTurnTools([], "hello there", {
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: ["does-not-exist"],
    });
    assert.ok(!result.skills.some(s => s.name === "does-not-exist"));
    assert.deepStrictEqual(result.notFound, ["does-not-exist"]);
  });

  test("pendingForcedSkillNames is read by value — the caller owns consuming its own queue", () => {
    const forced = ["forced-only-skill"];
    planTurnTools([], "hi", { turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: forced });
    assert.deepStrictEqual(forced, ["forced-only-skill"], "planTurnTools must not mutate the array it was given");
  });
});

describe("planTurnTools — tool profile classification", () => {
  test("respects shellAllowed:false by omitting run_shell even when a shell-profile keyword matches", () => {
    const result = planTurnTools([], "run a shell command to check status", {
      turnNum: 1, skillIndex, shellAllowed: false, pendingForcedSkillNames: [],
    });
    assert.ok(!result.names.has("run_shell"));
  });

  test("offers run_shell when shellAllowed:true and the text matches the shell profile", () => {
    const result = planTurnTools([], "run a shell command to check status", {
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [],
    });
    assert.ok(result.names.has("run_shell"));
  });

  test("turn 1 or below always includes the FIRST_TURN_TOOLS recall floor", () => {
    const result = planTurnTools([], "hello", {
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [],
    });
    assert.ok(result.names.has("recall"));
  });
});

describe("planTurnTools — vision flags", () => {
  test("flags hasInlineImage/standaloneVision for a bare 'describe this image' turn with an inline image block", () => {
    const messages = [{ role: "user", content: [
      { type: "text", text: "describe this image" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
    ] }];
    const result = planTurnTools(messages, "describe this image", {
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [],
    });
    assert.strictEqual(result.hasInlineImage, true);
    assert.strictEqual(result.standaloneVision, true);
  });

  test("does not flag hasInlineImage when there is no image block", () => {
    const result = planTurnTools([{ role: "user", content: "hello" }], "hello", {
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [],
    });
    assert.strictEqual(result.hasInlineImage, false);
    assert.strictEqual(result.standaloneVision, false);
  });

  test("derives hasInlineImage/standaloneVision from imageMessages, not messages, when imageMessages is given", () => {
    const untrimmedWithStaleImage = [{ role: "user", content: [
      { type: "text", text: "describe this image" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
    ] }];
    const trimmedNoImage = [{ role: "user", content: "read this file" }];
    const result = planTurnTools(untrimmedWithStaleImage, "read this file", {
      turnNum: 2, skillIndex, shellAllowed: true, pendingForcedSkillNames: [],
      imageMessages: trimmedNoImage,
    });
    assert.strictEqual(result.hasInlineImage, false, "the stale image lives only in the untrimmed `messages`, not in imageMessages");
    assert.strictEqual(result.standaloneVision, false);
  });

  test("imageMessages defaults to messages when omitted (every non-llama.cpp caller)", () => {
    const messages = [{ role: "user", content: [
      { type: "text", text: "describe this image" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
    ] }];
    const result = planTurnTools(messages, "describe this image", {
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [],
    });
    assert.strictEqual(result.hasInlineImage, true);
  });
});
