import { parseSlashSkill, getAlwaysOnSkills, skillScriptTools } from "../workers/skills.js";
import { isStandaloneVisionRequest } from "../helpers/imageBridge.js";
import {
  SYNTHETIC_USER,
  TOOL_PROFILES,
  HOST_TOOL_PROFILES,
  FIRST_TURN_TOOLS,
  ALWAYS_ON_PROFILES,
  filterShellTools,
} from "./tool-profiles.js";

export function extractUserText(m) {
  const c = m.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.find(b => b.type === "text")?.text ?? "";
  return "";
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
  return { skills, notFound };
}

export function planTurnTools(messages, userText, {
  turnNum,
  skillIndex,
  shellAllowed,
  pendingForcedSkillNames = [],
  loadedToolNames = [],
  imageMessages = messages,
} = {}) {
  const lastUser = [...messages].reverse().find(m => m.role === "user");
  const currentIsSynthetic = !!lastUser?.[SYNTHETIC_USER] && extractUserText(lastUser) === userText;
  const currentSlash = currentIsSynthetic ? { forcedNames: [], notFound: [] } : parseSlashSkill(userText, skillIndex);

  let names = namesForProfiles(ALWAYS_ON_PROFILES);
  if (turnNum <= 1) for (const n of FIRST_TURN_TOOLS) names.add(n);
  for (const n of loadedToolNames) names.add(n);

  const forcedNames = [...new Set([...pendingForcedSkillNames, ...currentSlash.forcedNames])];
  const { skills, notFound } = resolveSkills(skillIndex, forcedNames, currentSlash.notFound);
  for (const skill of skills) for (const name of skillScriptTools(skill)) names.add(name);
  names = filterShellTools(names, { shellAllowed });

  const hasInlineImage = imageMessages.some(m =>
    m.role === "user" && Array.isArray(m.content) &&
    m.content.some(b => b?.type === "image" && b.source?.data),
  );
  const standaloneVision = hasInlineImage && isStandaloneVisionRequest(userText, { hasImage: true });

  return { turnNum, names, skills, notFound, hasInlineImage, standaloneVision };
}
