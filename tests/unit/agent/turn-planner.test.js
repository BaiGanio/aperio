// tests/unit/agent/turn-planner.test.js
//
// Coverage for lib/agent/turn-planner.js's planTurnTools() — extracted from
// lib/agent/index.js's ensureTurn() (issue #307 Phase 5a). Uses the real
// loadSkillIndex() against a temp skills/ dir (not a hand-built fixture) so
// this test exercises the real skill loader/matcher instead of guessing at
// their internal object shape or scoring thresholds.

import "#require-box";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { injectSkill, loadSkillIndex } from "../../../lib/workers/skills.js";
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
  writeSkill("widget-helper", { load: "on-demand" });
  writeSkill("forced-only-skill", { load: "on-demand" });
  skillIndex = loadSkillIndex(path.join(root, "skills"), path.join(root, "var", "skills"), []);
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("planTurnTools — skills (forced first, then always-on; nothing else)", () => {
  test("injects forced then always-on skills, and nothing for a message that only mentions a skill", () => {
    const result = planTurnTools([], "please use the widget helper on this", {
      turnNum: 2, skillIndex, shellAllowed: true, pendingForcedSkillNames: ["forced-only-skill"],
    });
    assert.deepStrictEqual(result.skills.map(s => s.name), ["forced-only-skill", "always-on-skill"]);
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

describe("planTurnTools — shell and first-turn tools", () => {
  test("respects shellAllowed:false by omitting run_shell", () => {
    const result = planTurnTools([], "run a shell command to check status", {
      turnNum: 1, skillIndex, shellAllowed: false, pendingForcedSkillNames: [],
    });
    assert.ok(!result.names.has("run_shell"));
  });

  test("offers run_shell when shellAllowed:true", () => {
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

describe("planTurnTools — fixed core plus loaded tools (#657)", () => {
  const ticketMessages = [
    "what are your thoughts on the design of docs/index.html?",
    "where is docs/index.html? give me your thoughts on the design",
    "can you look at docs/index.html and tell me what you think",
    "read docs/index.html",
  ];
  const plan = (text, extra = {}) => planTurnTools([], text, {
    turnNum: 2, skillIndex, shellAllowed: true, pendingForcedSkillNames: [], ...extra,
  });

  test("the four ticket messages all get read_file, grep_files, write_file and edit_file", () => {
    for (const text of ticketMessages) {
      const { names } = plan(text);
      for (const name of ["read_file", "grep_files", "write_file", "edit_file"]) {
        assert.ok(names.has(name), `${name} missing for: "${text}"`);
      }
    }
  });

  test("the words of a message never change the tool set", () => {
    const base = [...plan("hi").names];
    for (const text of [...ticketMessages, "search the web for github issues and query the database", "delete old.txt and index this folder"]) {
      assert.deepStrictEqual([...plan(text).names], base, text);
    }
  });

  test("tool_search and load_skill are always offered", () => {
    const { names } = plan("hi");
    assert.ok(names.has("tool_search"));
    assert.ok(names.has("load_skill"));
  });

  test("run_shell is always offered while shell is on and never while it is off", () => {
    for (const text of ["hello", "read docs/index.html"]) {
      assert.ok(plan(text).names.has("run_shell"), text);
      assert.ok(!plan(text, { shellAllowed: false }).names.has("run_shell"), text);
    }
  });

  test("loaded tools join the plan", () => {
    assert.ok(plan("hello", { loadedToolNames: ["db_query"] }).names.has("db_query"));
  });

  test("loading run_shell does not offer it while shell is off", () => {
    assert.ok(!plan("hello", { shellAllowed: false, loadedToolNames: ["run_shell"] }).names.has("run_shell"));
  });

  test("delete_file stays out of the core", () => {
    assert.ok(!plan("delete docs/index.html").names.has("delete_file"));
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

describe("a disabled skill never loads (F-R4-A10-1)", () => {
  let home, index;
  before(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "aperio-disabled-skill-"));
    writeSkill("retired", { load: "never", content: "RETIRED BODY", at: home });
    writeSkill("child", { dependsOn: "retired", content: "CHILD BODY", at: home });
    index = loadSkillIndex(path.join(home, "skills"), path.join(home, "var", "skills"), []);
  });
  after(() => { fs.rmSync(home, { recursive: true, force: true }); });

  const plan = (text, forced = []) => planTurnTools([], text, { turnNum: 1, skillIndex: index, shellAllowed: true, pendingForcedSkillNames: forced });

  for (const [name, args] of Object.entries({
    "/skill name": ["/skill retired do it"],
    "/name": ["/retired do it", ["retired"]],
    "a one-shot pick": ["do it", ["retired"]],
  })) test(`not with ${name}`, () => {
    const { skills, notFound } = plan(...args);
    assert.deepEqual(skills, []);
    assert.deepEqual(notFound, ["retired"]);
  });

  test("not as a dependency of another skill", () => {
    const [child] = plan("do it", ["child"]).skills;
    const injected = injectSkill(child, index);
    assert.match(injected, /CHILD BODY/);
    assert.doesNotMatch(injected, /RETIRED BODY/);
  });
});
