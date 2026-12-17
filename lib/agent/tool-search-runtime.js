import {
  TOOL_PROFILES, HOST_TOOL_PROFILES, ALWAYS_ON_PROFILES, filterShellTools, filterSelfMemoryTools,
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
    const added = loadedTools.load(messages, names.filter(name => toolSchemas.has(name)));
    return { added, unknown };
  }

  function toolSearchOffered() {
    return toolSchemas.has(TOOL_SEARCH_NAME);
  }

  function toolGroups() {
    return { ...TOOL_PROFILES, ...HOST_TOOL_PROFILES };
  }

  function searchableToolNames() {
    const names = mcpTools.map(tool => tool.name).filter(name => name !== TOOL_SEARCH_NAME);
    const allowed = filterSelfMemoryTools(filterShellTools(names, { shellAllowed: isShellAllowed() }), { providerIsLocal: providerIsLocal() });
    return names.filter(name => allowed.has(name));
  }

  function alwaysOfferedNames() {
    const groups = toolGroups();
    return new Set([...coreHostToolNames, ...ALWAYS_ON_PROFILES.flatMap(profile => [...(groups[profile] ?? [])])]);
  }

  function deferredToolGroups() {
    return groupDeferredTools(searchableToolNames(), toolGroups(), alwaysOfferedNames());
  }

  function baseToolNames() {
    if (!modelIsCapable()) return [];
    const always = alwaysOfferedNames();
    const allowed = new Set([TOOL_SEARCH_NAME, ...searchableToolNames()]);
    return mcpTools.map(tool => tool.name).filter(name => always.has(name) && allowed.has(name) && toolSchemas.has(name));
  }

  function describeTool(name) {
    return mcpTools.find(tool => tool.name === name)?.description ?? "";
  }

  function runToolSearch({ query }, { messages, userText }) {
    if (!Array.isArray(messages)) return "❌ tool_search can only run inside a conversation turn.";
    const matched = matchTools(query, { names: searchableToolNames(), groups: toolGroups(), describe: describeTool });
    loadToolNames(messages, matched);
    const turnText = currentTurnFor(messages)?.userText ?? userText ?? "";
    const offered = resolveToolNamesForTurn(ensureTurn(messages, turnText));
    const schemaOf = providerIsLocal() ? name => toolSchemas.get(name) : null;
    return formatToolSearchResult({ query, matched, offered, describe: describeTool, schemaOf, groupNames: [...deferredToolGroups().keys()] });
  }

  function getDeferredToolPrompt() {
    if (!toolSearchOffered() || !modelIsCapable()) return "";
    return formatDeferredToolList(deferredToolGroups());
  }

  return { loadToolNames, runToolSearch, getDeferredToolPrompt, baseToolNames };
}
