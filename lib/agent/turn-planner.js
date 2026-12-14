/**
 * lib/agent/turn-planner.js — pure turn analysis (issue #307 Phase 5a, category 1).
 *
 * Extracted from lib/agent/index.js's ensureTurn(): text extraction, slash-skill
 * parsing, keyword tool-profile classification, and skill matching/merging
 * (forced > always-on > keyword > semantic). Deliberately excludes schema-token
 * budget capping (capToolsForProvider) — that stays with tool-profiles.js/index.js
 * since it needs live provider state (contextWindow), not just the turn's text.
 *
 * No closures, no side effects: pendingForcedSkillNames/pendingSemanticSkillNames
 * are consumed by VALUE (the caller in index.js owns resetting its own queues —
 * same "exactly one place owns this state" convention as lib/emitters/handlers/ws/*.js).
 * The "skills_not_found" emit also stays with the caller, which has the emitter.
 */
import { parseSlashSkill, matchSkills, getAlwaysOnSkills } from "../workers/skills.js";
import { isStandaloneVisionRequest } from "../helpers/imageBridge.js";
import {
  SYNTHETIC_USER,
  PREFLIGHT_TOOL_USE,
  TOOL_PROFILES,
  HOST_TOOL_PROFILES,
  FIRST_TURN_TOOLS,
  CORE_TOOL_PROFILES,
  skillPinTurns,
  classifyProfiles,
  filterToolsForIntent,
  filterShellTools,
} from "./tool-profiles.js";

export function extractUserText(m) {
  const c = m.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.find(b => b.type === "text")?.text ?? "";
  return "";
}

const RECENT_USER_TURNS = 2;
export function recentUserText(messages, userText) {
  const all = messages
    .filter(m => m.role === "user" && !m[SYNTHETIC_USER])
    .map(extractUserText)
    .filter(Boolean);
  const priors = (all.length > 0 && all[all.length - 1] === userText) ? all.slice(0, -1) : all;
  const window = priors.slice(-(RECENT_USER_TURNS - 1));
  return [...window, userText].filter(Boolean).join(" ");
}

function toolNamesCalled(messages, startIdx, endIdx) {
  const names = new Set();
  for (const m of messages.slice(startIdx, endIdx)) {
    if (m.role !== "assistant" || m[PREFLIGHT_TOOL_USE] || !Array.isArray(m.content)) continue;
    for (const b of m.content) if (b?.type === "tool_use" && b.name) names.add(b.name);
  }
  return names;
}

function realUserTurns(messages) {
  const turns = [];
  messages.forEach((m, idx) => {
    if (m.role !== "user" || m[SYNTHETIC_USER]) return;
    const raw = extractUserText(m);
    if (!raw) return;
    turns.push({ idx, raw });
  });
  return turns;
}

// Skill stickiness across a multi-turn workflow (2026-08-13, #250).
//
// Skill matching is deliberately NOT windowed (see the comment in
// planTurnTools): a skill is a heavy, user-visible injection, and folding the
// previous turn's vocabulary into the match text made stale skills attach to
// unrelated follow-ups. That fix is still right, and this does not undo it —
// it addresses the opposite failure, found live on the WS2 T-G2.3 gate.
//
// Curated skill keywords describe how a user OPENS a topic ("how much did I
// spend on utilities"), never how they follow it up ("finish saving them
// now"). `scoreSkill`'s `qualifies` gate requires a literal curated-keyword
// hit, so a workflow skill scores highest of any skill on its own follow-up
// turns and is still dropped: on the provenance ladder,
// `document-intelligence` attached to turn 0 and to no turn after it, while
// `reasoning-planning` (whose keywords are generic process words) attached to
// the turn that mattered and told the model to emit a plan as prose. The model
// then narrated the write it was supposed to perform — four rounds of SKILL.md
// wording were edits to a document that was not in context.
//
// The carry is deliberately narrow, so a stale skill cannot outlive its flow:
//   - At most MAX_CARRIED_SKILLS topics, most-recent-first, oldest evicted.
//     Plain replace-on-new-match was tried first and is wrong: a generic
//     process skill matches trivially mid-flow (`reasoning-planning` scores on
//     the bare word "breakdown"), so it would silently evict the domain
//     workflow that earned the carry — the very failure this exists to fix.
//     Replaying the real provenance ladder showed exactly that, dropping
//     `document-intelligence` at the turn after the interloper. Two is enough
//     for a workflow to survive one interloper and still bounded: a second,
//     genuinely different topic evicts the first.
//   - Gated on the flow still USING TOOLS. `sinceLastToolUse` is the same
//     signal computeStickyProfiles pins on: a workflow mid-flight keeps
//     calling tools, so it keeps its instructions, while ordinary chat after a
//     tool-using turn drops them within the window. This is what keeps the
//     original bug fixed — "hey, how are you?" is not a tool-using flow.
//   - Bounded by SKILL_PIN_TURNS (default 4, `APERIO_SKILL_PIN_TURNS=0`
//     disables), shorter than TOOL_PIN_TURNS because a wrongly-carried skill
//     costs far more prompt tokens than a wrongly-carried tool schema.
// Carried skills are appended AFTER this turn's own matches in planTurnTools,
// so a genuine topic pivot always outranks them.
const MAX_CARRIED_SKILLS = 2;
function computeSkillPin(messages, skillIndex, { currentIsSynthetic = false } = {}) {
  const pinTurns = skillPinTurns();
  if (!pinTurns || !skillIndex?.length) return { carried: [], active: false };
  const turns = realUserTurns(messages);
  const historical = currentIsSynthetic ? turns : turns.slice(0, -1);
  const endIdx = currentIsSynthetic ? messages.length : (turns[turns.length - 1]?.idx ?? messages.length);
  let carried = [];
  let sinceMatch = Infinity;
  let sinceLastToolUse = Infinity;
  for (let i = 0; i < historical.length; i++) {
    const { idx, raw } = historical[i];
    const nextIdx = historical[i + 1]?.idx ?? endIdx;
    const toolUsedAfter = toolNamesCalled(messages, idx + 1, nextIdx).size > 0;
    const slash = parseSlashSkill(raw, skillIndex);
    const matched = matchSkills(slash.cleanedText, skillIndex, { limit: 3 });
    if (matched.length) {
      const merged = [];
      for (const s of [...matched, ...carried]) {
        if (!merged.some(m => m.name === s.name)) merged.push(s);
      }
      carried = merged.slice(0, MAX_CARRIED_SKILLS);
      sinceMatch = 0;
    } else {
      sinceMatch += 1;
    }
    sinceLastToolUse = toolUsedAfter ? 0 : sinceLastToolUse + 1;
  }
  const active = sinceMatch < pinTurns && sinceLastToolUse < pinTurns;
  return { carried: active ? carried : [], active };
}

// Byte-stable skill block for a live flow (2026-08-13 round 7, #250).
//
// The carry above keeps the RIGHT skills attached; this keeps the resolved
// block BYTE-IDENTICAL from turn to turn, which is a different property and
// the one llama.cpp's KV cache is paid in. Skills live in the cached system
// prompt (see model-context-middleware.js's skill-injection stage), so the
// block sits in the prompt prefix: while it does not change, a turn boundary
// is a pure append and reuse is near-total; the moment the matched SET
// changes, the prompt diverges at byte 0 and NOTHING is reused.
//
// Measured on the round-6 verification run: with the set stable, turn 0→1
// went from 33,836 reprocessed tokens / 306 s to 845 / 11.8 s. At the turn
// 1→2 boundary one extra skill matched (sysBytes 46,134 → 52,810) and that
// single turn reprocessed ~45k tokens and burned its whole 600 s ceiling
// without emitting a tool call. Recomputing per turn is therefore worse than
// useless here: a generic process skill (`reasoning-planning` scores on the
// bare word "breakdown") matches trivially mid-flow and costs the entire
// cache.
//
// So: once a flow's block is resolved, it is FROZEN for the pin window —
// this turn's own new matches are ignored while the window is live. Bounds,
// all pre-existing:
//   - llama.cpp only (`providerName`), the one provider whose cache this
//     serves, same scoping as computeStickyProfiles' sticky tool array.
//     Every other provider keeps per-turn matching exactly as before.
//   - Only while computeSkillPin reports the window ACTIVE: the flow is
//     still calling tools and still matching something within
//     SKILL_PIN_TURNS. Ordinary chat after a flow drops the pin on the same
//     signal that already prevents skill bleed.
//   - Forced skills (/skill, wsHandler `forcedSkills`) are prepended fresh
//     every turn and are not themselves pinned; the pin covers the block
//     behind them, so a run that forces the same set on every turn (the
//     harness's `forcedSkills`) is still byte-stable. A forced skill that
//     ALSO matches this turn's text enters the block like any other match.
//   - Dropped whole if any pinned name has left the index (a reloaded
//     skills/ dir re-resolves from scratch rather than replaying a stale
//     name); resolution goes through the CURRENT index, so an edited SKILL.md
//     still takes effect.
// Trade-off, deliberately taken: a genuine topic pivot inside a live
// tool-using llama.cpp flow does not attach its new skill until the window
// closes (≤ SKILL_PIN_TURNS turns) or the user forces it with /skill. The
// alternative is the measured 600 s per-turn abort.
function resolvePinnedSkills(pinnedSkillNames, skillIndex) {
  if (!pinnedSkillNames?.length) return null;
  const resolved = [];
  for (const name of pinnedSkillNames) {
    const skill = skillIndex.find(s => s.name === name);
    if (!skill) return null;
    resolved.push(skill);
  }
  return resolved;
}

function namesForProfiles(profiles) {
  return new Set([...profiles].flatMap((p) => [
    ...(TOOL_PROFILES[p] ?? []),
    ...(HOST_TOOL_PROFILES[p] ?? []),
  ]));
}

export function planTurnTools(messages, userText, {
  turnNum,
  skillIndex,
  shellAllowed,
  pendingForcedSkillNames = [],
  pendingSemanticSkillNames = [],
  pinnedSkillNames = [],
  loadedToolNames = [],
  currentLoadedToolNames = [],
  providerName,
  imageMessages = messages,
} = {}) {
  const lastUser = [...messages].reverse().find(m => m.role === "user");
  const currentIsSynthetic = !!lastUser?.[SYNTHETIC_USER] && extractUserText(lastUser) === userText;

  const rawText = currentIsSynthetic ? "" : recentUserText(messages, userText);
  const slashResult = parseSlashSkill(rawText, skillIndex);
  const text = currentIsSynthetic ? "" : slashResult.cleanedText;

  const currentSlash = currentIsSynthetic ? { forcedNames: [], notFound: [], cleanedText: "" } : parseSlashSkill(userText, skillIndex);
  const skillMatchText = currentIsSynthetic ? "" : currentSlash.cleanedText;

  const profiles = classifyProfiles(currentIsSynthetic ? "" : text);
  let names = namesForProfiles(profiles);
  const currentTurnNames = namesForProfiles(classifyProfiles(skillMatchText));
  for (const n of namesForProfiles(CORE_TOOL_PROFILES)) currentTurnNames.add(n);
  for (const n of loadedToolNames) names.add(n);
  for (const n of currentLoadedToolNames) currentTurnNames.add(n);
  if (turnNum <= 1) for (const n of FIRST_TURN_TOOLS) names.add(n);
  names = filterShellTools(names, { shellAllowed });
  names = filterToolsForIntent(names, text);
  const alwaysOn = getAlwaysOnSkills(skillIndex);
  const matched  = matchSkills(skillMatchText, skillIndex, { limit: 3 });
  const skills = [];
  const seen = new Set();

  const forcedNames = [...new Set([...pendingForcedSkillNames, ...currentSlash.forcedNames])];
  const notFound = [...currentSlash.notFound];
  for (const name of forcedNames) {
    const skill = skillIndex.find(s => s.name === name);
    if (skill && !seen.has(skill.name)) {
      skills.push(skill);
      seen.add(skill.name);
    } else if (!skill && !notFound.includes(name)) {
      notFound.push(name);
    }
  }

  const semanticMatched = pendingSemanticSkillNames
    .map(n => skillIndex.find(s => s.name === n))
    .filter(Boolean);
  const skillPin = computeSkillPin(messages, skillIndex, { currentIsSynthetic });
  const carriedSkills = currentIsSynthetic ? [] : skillPin.carried;
  const pinnedBlock = skillPin.active && providerName === "llamacpp"
    ? resolvePinnedSkills(pinnedSkillNames, skillIndex)
    : null;
  const blockSkills = pinnedBlock ?? [...alwaysOn, ...matched, ...semanticMatched, ...carriedSkills];
  for (const s of blockSkills) {
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    skills.push(s);
  }
  const skillPinNames = currentIsSynthetic ? null : [...new Set(blockSkills.map(s => s.name))];
  for (const s of skills) {
    if (s.content?.includes("`node ")) { names.add("run_node_script"); currentTurnNames.add("run_node_script"); }
    if (s.content?.includes("`python")) { names.add("run_python_script"); currentTurnNames.add("run_python_script"); }
  }

  const hasInlineImage = imageMessages.some(m =>
    m.role === "user" && Array.isArray(m.content) &&
    m.content.some(b => b?.type === "image" && b.source?.data),
  );
  const standaloneVision = hasInlineImage && isStandaloneVisionRequest(userText, { hasImage: true });

  return {
    turnNum, profiles, names, currentTurnNames, skills, notFound,
    skillPinNames, skillsPinned: !!pinnedBlock, hasInlineImage, standaloneVision,
  };
}
