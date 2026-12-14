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
import { capToolsForWindow, skillPinTurns, SYNTHETIC_USER } from "../../../lib/agent/tool-profiles.js";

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

describe("planTurnTools — skill priority (forced > always-on > keyword)", () => {
  test("orders skills forced-first, then always-on, then keyword match, with no duplicates", () => {
    const messages = [];
    const userText = "please use the widget helper on this";
    const result = planTurnTools(messages, userText, {
      turnNum: 2,
      skillIndex,
      shellAllowed: true,
      pendingForcedSkillNames: ["forced-only-skill"],
      pendingSemanticSkillNames: [],
    });
    assert.deepStrictEqual(
      result.skills.map(s => s.name),
      ["forced-only-skill", "always-on-skill", "widget-helper"],
    );
  });

  test("a forced skill name not present in the index is reported in notFound, not in skills", () => {
    const result = planTurnTools([], "hello there", {
      turnNum: 1,
      skillIndex,
      shellAllowed: true,
      pendingForcedSkillNames: ["does-not-exist"],
      pendingSemanticSkillNames: [],
    });
    assert.ok(!result.skills.some(s => s.name === "does-not-exist"));
    assert.deepStrictEqual(result.notFound, ["does-not-exist"]);
  });

  test("semantic-rescue names are merged like a keyword match, after forced and always-on", () => {
    const result = planTurnTools([], "totally unrelated text with no name match", {
      turnNum: 2,
      skillIndex,
      shellAllowed: true,
      pendingForcedSkillNames: [],
      pendingSemanticSkillNames: ["widget-helper"],
    });
    assert.deepStrictEqual(
      result.skills.map(s => s.name),
      ["always-on-skill", "widget-helper"],
    );
  });

  test("pendingForcedSkillNames/pendingSemanticSkillNames are read by value — the caller owns consuming its own queues", () => {
    const forced = ["forced-only-skill"];
    planTurnTools([], "hi", { turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: forced, pendingSemanticSkillNames: [] });
    assert.deepStrictEqual(forced, ["forced-only-skill"], "planTurnTools must not mutate the array it was given");
  });
});

describe("planTurnTools — tool profile classification", () => {
  test("respects shellAllowed:false by omitting run_shell even when a shell-profile keyword matches", () => {
    const result = planTurnTools([], "run a shell command to check status", {
      turnNum: 1, skillIndex, shellAllowed: false, pendingForcedSkillNames: [], pendingSemanticSkillNames: [],
    });
    assert.ok(!result.names.has("run_shell"));
  });

  test("offers run_shell when shellAllowed:true and the text matches the shell profile", () => {
    const result = planTurnTools([], "run a shell command to check status", {
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [], pendingSemanticSkillNames: [],
    });
    assert.ok(result.names.has("run_shell"));
  });

  test("turn 1 or below always includes the FIRST_TURN_TOOLS recall floor", () => {
    const result = planTurnTools([], "hello", {
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [], pendingSemanticSkillNames: [],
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
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [], pendingSemanticSkillNames: [],
    });
    assert.strictEqual(result.hasInlineImage, true);
    assert.strictEqual(result.standaloneVision, true);
  });

  test("does not flag hasInlineImage when there is no image block", () => {
    const result = planTurnTools([{ role: "user", content: "hello" }], "hello", {
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [], pendingSemanticSkillNames: [],
    });
    assert.strictEqual(result.hasInlineImage, false);
    assert.strictEqual(result.standaloneVision, false);
  });

  // Regression for a P2 review finding: model-context-middleware.js passes
  // the FULL untrimmed history as `messages` (so the sticky pin/carry fold can
  // see historical tool-using turns the context-trimmer already shed) but must
  // pass the TRIMMED, model-facing history as `imageMessages` — an image old
  // enough to have fallen out of the trimmed context is no longer visible to
  // the model, so it must not still classify an unrelated later turn ("read
  // this file") as standalone vision and clear every tool via filterVisionTools.
  test("derives hasInlineImage/standaloneVision from imageMessages, not messages, when imageMessages is given", () => {
    const untrimmedWithStaleImage = [{ role: "user", content: [
      { type: "text", text: "describe this image" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "pixels" } },
    ] }];
    const trimmedNoImage = [{ role: "user", content: "read this file" }];
    const result = planTurnTools(untrimmedWithStaleImage, "read this file", {
      turnNum: 2, skillIndex, shellAllowed: true, pendingForcedSkillNames: [], pendingSemanticSkillNames: [],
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
      turnNum: 1, skillIndex, shellAllowed: true, pendingForcedSkillNames: [], pendingSemanticSkillNames: [],
    });
    assert.strictEqual(result.hasInlineImage, true);
  });
});

// Skill stickiness across a multi-turn workflow (#250, 2026-08-13). Found on
// the WS2 T-G2.3 gate: curated skill keywords describe how a user OPENS a
// topic, never how they follow it up, so `document-intelligence` attached to
// turn 0 of the provenance ladder and to no turn after it — four rounds of
// SKILL.md wording were edits to a document that was not in context on the
// turn they targeted. The carry must not undo the original no-windowing fix
// (a stale skill riding along on unrelated chat), hence the tool-use gate.
describe("planTurnTools — skill stickiness across a tool-using flow", () => {
  // "widget-helper" matches by direct name mention; the follow-ups below
  // deliberately contain no skill vocabulary at all, exactly like the real
  // ladder's "finish saving them now" / "give me the breakdown and total".
  const openedFlow = [
    { role: "user", content: "please use the widget helper on this" },
    { role: "assistant", content: [{ type: "tool_use", name: "doc_batch", input: {}, id: "s1" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "s1", content: "ok" }] },
    { role: "assistant", content: "Read the documents." },
  ];
  const plan = (messages, userText, turnNum = 2) => planTurnTools(messages, userText, {
    turnNum, skillIndex, shellAllowed: true, pendingForcedSkillNames: [], pendingSemanticSkillNames: [],
  });

  test("carries a matched skill into a follow-up turn that matches nothing itself", () => {
    const messages = [...openedFlow, { role: "user", content: "finish saving them now" }];
    const withoutCarry = plan([{ role: "user", content: "finish saving them now" }], "finish saving them now");
    assert.ok(!withoutCarry.skills.some(s => s.name === "widget-helper"),
      "guard: the follow-up text alone must not match the skill, or this test proves nothing");
    assert.ok(plan(messages, "finish saving them now").skills.some(s => s.name === "widget-helper"));
  });

  test("does not carry when the flow never used a tool (the original stale-skill bug stays fixed)", () => {
    const chatOnly = [
      { role: "user", content: "please use the widget helper on this" },
      { role: "assistant", content: "Sure, here's what I think." },
      { role: "user", content: "hey, how are you?" },
    ];
    assert.ok(!plan(chatOnly, "hey, how are you?").skills.some(s => s.name === "widget-helper"));
  });

  // A generic process skill matching mid-flow must not evict the domain
  // workflow that opened it — replaying the real provenance ladder showed
  // `reasoning-planning` (which scores on the bare word "breakdown") doing
  // exactly that to `document-intelligence` under a plain replace rule.
  test("a workflow survives one interloper match, and a second topic evicts it", () => {
    const interloper = [
      { role: "user", content: "now run the forced only skill instead" },
      { role: "assistant", content: [{ type: "tool_use", name: "db_query", input: {}, id: "s2" }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "s2", content: "ok" }] },
      { role: "assistant", content: "Done." },
    ];
    const survives = plan([...openedFlow, ...interloper, { role: "user", content: "and the total?" }],
      "and the total?", 3).skills.map(s => s.name);
    assert.ok(survives.includes("forced-only-skill"), "the most recent match is carried");
    assert.ok(survives.includes("widget-helper"), "the workflow that opened the flow is not evicted by one interloper");

    const second = [
      { role: "user", content: "use the always on skill for this part" },
      { role: "assistant", content: [{ type: "tool_use", name: "db_query", input: {}, id: "s3" }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "s3", content: "ok" }] },
      { role: "assistant", content: "Done." },
    ];
    const evicted = plan([...openedFlow, ...interloper, ...second, { role: "user", content: "and the total?" }],
      "and the total?", 4).skills.map(s => s.name);
    assert.ok(!evicted.includes("widget-helper"), "the oldest carried topic is evicted once two newer ones exist");
  });

  test("this turn's own match outranks a carried skill", () => {
    const messages = [...openedFlow, { role: "user", content: "use the forced only skill now" }];
    const names = plan(messages, "use the forced only skill now").skills.map(s => s.name);
    assert.ok(names.indexOf("forced-only-skill") < names.indexOf("widget-helper"),
      "a genuine pivot ranks ahead of the pinned flow's skill");
  });

  test("expires once the flow goes quiet for longer than the pin window", () => {
    const quiet = Array.from({ length: skillPinTurns() + 1 }, () => ([
      { role: "user", content: "ok" },
      { role: "assistant", content: "Sure." },
    ])).flat();
    const messages = [...openedFlow, ...quiet, { role: "user", content: "and now?" }];
    assert.ok(!plan(messages, "and now?", 9).skills.some(s => s.name === "widget-helper"));
  });
});

// The second half of the 2026-08-13 KV-reuse fix (#250). Skills live in the
// cached system prompt, so the block only pays while it is BYTE-STABLE across
// turns: on the round-6 verification run one extra skill matching at the turn
// 1→2 boundary (sysBytes 46,134 → 52,810) diverged the prompt at byte 0,
// reprocessed ~45k tokens and burned that turn's whole 600 s ceiling. The pin
// freezes a live flow's resolved block; the caller (index.js's ensureTurn)
// stores `skillPinNames` per conversation and feeds it back as
// `pinnedSkillNames`.
describe("planTurnTools — skill-block pin (byte-stable block across a live flow)", () => {
  // Same shape as the stickiness suite above: an opening turn that matches
  // widget-helper and calls a tool, so the pin window is live afterwards.
  const openedFlow = [
    { role: "user", content: "please use the widget helper on this" },
    { role: "assistant", content: [{ type: "tool_use", name: "doc_batch", input: {}, id: "s1" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "s1", content: "ok" }] },
    { role: "assistant", content: "Read the documents." },
  ];
  // The interloper: a follow-up turn that matches a DIFFERENT skill by name,
  // standing in for `reasoning-planning` scoring on the bare word "breakdown"
  // mid-flow — the exact shape that moved the real block.
  const pivotText = "use the forced only skill now";
  const pivotFlow = [...openedFlow, { role: "user", content: pivotText }];
  const plan = (messages, userText, opts = {}) => planTurnTools(messages, userText, {
    turnNum: 2, skillIndex, shellAllowed: true,
    pendingForcedSkillNames: [], pendingSemanticSkillNames: [], ...opts,
  });

  test("a mid-flow match does not change the block while the pin window is live (llama.cpp)", () => {
    const unpinned = plan(pivotFlow, pivotText, { providerName: "llamacpp" });
    assert.ok(unpinned.skills.some(s => s.name === "forced-only-skill"),
      "guard: without a pinned block this turn's own match does attach, or this test proves nothing");

    const pinned = plan(pivotFlow, pivotText, {
      providerName: "llamacpp",
      pinnedSkillNames: ["always-on-skill", "widget-helper"],
    });
    assert.equal(pinned.skillsPinned, true);
    assert.deepEqual(pinned.skills.map(s => s.name), ["always-on-skill", "widget-helper"],
      "the resolved block is the pinned one, verbatim and in order");
    assert.deepEqual(pinned.skillPinNames, ["always-on-skill", "widget-helper"],
      "and it is what gets stored for the next turn, unchanged");
  });

  test("feeding skillPinNames back yields a byte-identical block turn after turn", () => {
    const contentOf = r => r.skills.map(s => s.content).join("\n---\n");
    let pinnedSkillNames = [];
    const blocks = [];
    // Turn 0 resolves the block; turns 1-3 must reproduce it exactly, even
    // though each of them matches something of its own.
    for (const [messages, text] of [
      [[...openedFlow.slice(0, 1)], "please use the widget helper on this"],
      [pivotFlow, pivotText],
      [[...pivotFlow, { role: "user", content: "and the total?" }], "and the total?"],
      [[...pivotFlow, { role: "user", content: pivotText }], pivotText],
    ]) {
      const r = plan(messages, text, { providerName: "llamacpp", pinnedSkillNames });
      pinnedSkillNames = r.skillPinNames;
      blocks.push(contentOf(r));
    }
    assert.equal(new Set(blocks).size, 1, `the block must be byte-identical on every turn, got:\n${blocks.join("\n===\n")}`);
  });

  test("every other provider keeps per-turn matching (the pin is llama.cpp-only)", () => {
    const r = plan(pivotFlow, pivotText, { pinnedSkillNames: ["always-on-skill", "widget-helper"] });
    assert.equal(r.skillsPinned, false);
    assert.ok(r.skills.some(s => s.name === "forced-only-skill"),
      "a cloud provider's turn still attaches its own match");
  });

  test("the pin expires with the window, and the block re-resolves from scratch", () => {
    const quiet = Array.from({ length: skillPinTurns() + 1 }, () => ([
      { role: "user", content: "ok" },
      { role: "assistant", content: "Sure." },
    ])).flat();
    const messages = [...openedFlow, ...quiet, { role: "user", content: pivotText }];
    const r = plan(messages, pivotText, {
      turnNum: 9, providerName: "llamacpp", pinnedSkillNames: ["always-on-skill", "widget-helper"],
    });
    assert.equal(r.skillsPinned, false, "a flow that went quiet past the window is no longer pinned");
    assert.ok(!r.skills.some(s => s.name === "widget-helper"), "the stale block is gone (anti-bleed)");
    assert.ok(r.skills.some(s => s.name === "forced-only-skill"), "this turn's own match resolves normally");
  });

  test("a forced skill leads the block, is not itself pinned, and does not disturb the pinned rest", () => {
    const followUp = [...openedFlow, { role: "user", content: "and the total?" }];
    const r = plan(followUp, "and the total?", {
      providerName: "llamacpp",
      pendingForcedSkillNames: ["forced-only-skill"],
      pinnedSkillNames: ["always-on-skill", "widget-helper"],
    });
    assert.equal(r.skills[0].name, "forced-only-skill", "explicit intent still leads the block");
    assert.deepEqual(r.skills.slice(1).map(s => s.name), ["always-on-skill", "widget-helper"],
      "the pinned block behind it is unchanged, so a constantly-forced run stays byte-stable");
    assert.ok(!r.skillPinNames.includes("forced-only-skill"),
      "a one-off /skill must not become a pinned passenger on the turns after it");
  });

  test("a synthetic turn mid-flow still sends the pinned block and never overwrites it", () => {
    // Preflight injects synthetic messages mid-flow; the greeting is synthetic
    // too. Neither has user text of its own, so both used to resolve to an
    // empty block — dropping the whole ~23 KB skill body out of the cached
    // system prompt for that request and diverging the prefix.
    const synthetic = [...openedFlow, { role: "user", content: "", [SYNTHETIC_USER]: true }];
    const r = plan(synthetic, "", {
      providerName: "llamacpp", pinnedSkillNames: ["always-on-skill", "widget-helper"],
    });
    assert.equal(r.skillsPinned, true);
    assert.deepEqual(r.skills.map(s => s.name), ["always-on-skill", "widget-helper"]);
    assert.equal(r.skillPinNames, null, "and it must not write the pin the next real turn depends on");
  });

  test("a pinned name that has left the skill index drops the whole pin", () => {
    const r = plan(pivotFlow, pivotText, {
      providerName: "llamacpp",
      pinnedSkillNames: ["widget-helper", "skill-deleted-since"],
    });
    assert.equal(r.skillsPinned, false, "a reloaded index re-resolves rather than replaying a stale name");
    assert.ok(!r.skills.some(s => s.name === "skill-deleted-since"));
  });
});
