import { configOn } from "../config.js";
import {
  TOOL_PROFILES, HOST_TOOL_PROFILES, ALWAYS_ON_PROFILES, filterShellTools, filterSelfMemoryTools, countUserTurns,
} from "./tool-profiles.js";
import {
  TOOL_SEARCH_NAME, matchTools, groupDeferredTools, formatDeferredToolList, formatToolSearchResult,
} from "./host-tools/tool-search.js";

export function createToolSearchRuntime({
  mcpTools, toolSchemas, coreHostToolNames, loadedTools,
  isShellAllowed, providerIsLocal, modelIsCapable,
  ensureTurn, currentTurnFor, resolveToolNamesForTurn,
}) {
  function loadToolNames(messages, names) {
    const unknown = names.filter(name => !toolSchemas.has(name));
    const added = loadedTools.load(messages, names.filter(name => toolSchemas.has(name)), countUserTurns(messages));
    return { added, unknown };
  }

  function toolSearchOn() {
    return configOn("APERIO_TOOL_SEARCH") && toolSchemas.has(TOOL_SEARCH_NAME);
  }

  function toolGroups() {
    return { ...TOOL_PROFILES, ...HOST_TOOL_PROFILES };
  }

  function searchableToolNames() {
    const names = mcpTools.map(tool => tool.name).filter(name => name !== TOOL_SEARCH_NAME);
    const allowed = filterSelfMemoryTools(filterShellTools(names, { shellAllowed: isShellAllowed() }), { providerIsLocal: providerIsLocal() });
    return names.filter(name => allowed.has(name));
  }

  function deferredToolGroups() {
    const groups = toolGroups();
    const alwaysOffered = new Set([...coreHostToolNames, ...ALWAYS_ON_PROFILES.flatMap(profile => [...(groups[profile] ?? [])])]);
    return groupDeferredTools(searchableToolNames(), groups, alwaysOffered);
  }

  function describeTool(name) {
    return mcpTools.find(tool => tool.name === name)?.description ?? "";
  }

  function runToolSearch({ query }, { messages, userText }) {
    if (!toolSearchOn()) return "❌ tool_search is turned off (APERIO_TOOL_SEARCH).";
    if (!Array.isArray(messages)) return "❌ tool_search can only run inside a conversation turn.";
    const matched = matchTools(query, { names: searchableToolNames(), groups: toolGroups(), describe: describeTool });
    loadToolNames(messages, matched);
    const turnText = currentTurnFor(messages)?.userText ?? userText ?? "";
    const offered = resolveToolNamesForTurn(ensureTurn(messages, turnText));
    return formatToolSearchResult({ query, matched, offered, describe: describeTool, groupNames: [...deferredToolGroups().keys()] });
  }

  function getDeferredToolPrompt() {
    if (!toolSearchOn() || !modelIsCapable()) return "";
    return formatDeferredToolList(deferredToolGroups());
  }

  return { loadToolNames, toolSearchOn, runToolSearch, getDeferredToolPrompt };
}
