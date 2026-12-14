import { parseSlashSkill, matchSkills, getAlwaysOnSkills, skillScriptTools } from "../workers/skills.js";
import { isStandaloneVisionRequest } from "../helpers/imageBridge.js";
import {
  SYNTHETIC_USER,
  TOOL_PROFILES,
  HOST_TOOL_PROFILES,
  FIRST_TURN_TOOLS,
  CORE_TOOL_PROFILES,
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

function namesForProfiles(profiles) {
  return new Set([...profiles].flatMap((p) => [
    ...(TOOL_PROFILES[p] ?? []),
    ...(HOST_TOOL_PROFILES[p] ?? []),
  ]));
}

function resolveSkills(skillIndex, forcedNames, knownMissing) {
  const skills = [];
  const notFound = [...knownMissing];
  const seen = new Set();
  for (const name of forcedNames) {
    const skill = skillIndex.find(s => s.name === name);
    if (skill && !seen.has(skill.name)) {
      skills.push(skill);
      seen.add(skill.name);
    } else if (!skill && !notFound.includes(name)) {
      notFound.push(name);
    }
  }
  for (const skill of getAlwaysOnSkills(skillIndex)) {
    if (seen.has(skill.name)) continue;
    seen.add(skill.name);
    skills.push(skill);
  }
  return { skills, notFound, seen };
}

export function planTurnTools(messages, userText, {
  turnNum,
  skillIndex,
  shellAllowed,
  pendingForcedSkillNames = [],
  loadedToolNames = [],
  currentLoadedToolNames = [],
  imageMessages = messages,
} = {}) {
  const lastUser = [...messages].reverse().find(m => m.role === "user");
  const currentIsSynthetic = !!lastUser?.[SYNTHETIC_USER] && extractUserText(lastUser) === userText;

  const rawText = currentIsSynthetic ? "" : recentUserText(messages, userText);
  const text = currentIsSynthetic ? "" : parseSlashSkill(rawText, skillIndex).cleanedText;

  const currentSlash = currentIsSynthetic ? { forcedNames: [], notFound: [], cleanedText: "" } : parseSlashSkill(userText, skillIndex);
  const skillMatchText = currentIsSynthetic ? "" : currentSlash.cleanedText;

  const profiles = classifyProfiles(text);
  let names = namesForProfiles(profiles);
  const currentTurnNames = namesForProfiles(classifyProfiles(skillMatchText));
  for (const n of namesForProfiles(CORE_TOOL_PROFILES)) currentTurnNames.add(n);
  for (const n of loadedToolNames) names.add(n);
  for (const n of currentLoadedToolNames) currentTurnNames.add(n);
  if (turnNum <= 1) for (const n of FIRST_TURN_TOOLS) names.add(n);
  names = filterShellTools(names, { shellAllowed });
  names = filterToolsForIntent(names, text);

  const forcedNames = [...new Set([...pendingForcedSkillNames, ...currentSlash.forcedNames])];
  const { skills, notFound, seen } = resolveSkills(skillIndex, forcedNames, currentSlash.notFound);
  for (const skill of skills) {
    for (const name of skillScriptTools(skill)) {
      names.add(name);
      currentTurnNames.add(name);
    }
  }
  const matchedSkills = matchSkills(skillMatchText, skillIndex, { limit: 3 }).filter(s => !seen.has(s.name));

  const hasInlineImage = imageMessages.some(m =>
    m.role === "user" && Array.isArray(m.content) &&
    m.content.some(b => b?.type === "image" && b.source?.data),
  );
  const standaloneVision = hasInlineImage && isStandaloneVisionRequest(userText, { hasImage: true });

  return {
    turnNum, profiles, names, currentTurnNames, skills, matchedSkills, notFound, hasInlineImage, standaloneVision,
  };
}
