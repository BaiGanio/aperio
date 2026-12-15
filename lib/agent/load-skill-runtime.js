import { injectSkill, skillScriptTools } from "../workers/skills.js";
import { loadableSkills, formatSkillList, findSkills, formatLoadSkillResult } from "./host-tools/load-skill.js";

export function createLoadSkillRuntime({ getSkillIndex, loadToolNames, isOffered }) {
  function getSkillListPrompt() {
    if (!isOffered()) return "";
    return formatSkillList(loadableSkills(getSkillIndex()));
  }

  function getSkillFileListPrompt() {
    return formatSkillList(loadableSkills(getSkillIndex()), { withPaths: true });
  }

  function runLoadSkill({ name }, { messages, onSkillsLoaded }) {
    const index = getSkillIndex();
    const { found, missing } = findSkills(name, index);
    const loaded = found.map(skill => ({ name: skill.name, content: injectSkill(skill, index) }));
    if (loaded.length) onSkillsLoaded?.(found.map((skill, i) => ({ ...skill, content: loaded[i].content })));
    const wantedTools = [...new Set(loaded.flatMap(({ content }) => skillScriptTools({ content })))];
    const toolNames = wantedTools.length && Array.isArray(messages) ? wantedTools : [];
    if (toolNames.length) loadToolNames(messages, toolNames);
    return formatLoadSkillResult({ loaded, missing, toolNames, available: loadableSkills(index).map(skill => skill.name) });
  }

  return { getSkillListPrompt, getSkillFileListPrompt, runLoadSkill };
}
