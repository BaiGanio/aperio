import { offeredToolNames } from "./tool-profiles.js";

export const UNOFFERED_TOOL_FAILURE = "unofferedTool";

export function unofferedToolMessage(name) {
  return `❌ Tool "${name}" is not available in this turn. Use only the tools you were given.`;
}

export function createToolGate({ recordFailure, callTool, noTools = false }) {
  const offered = new Set();

  function offerTools(tools, kind) {
    for (const name of offeredToolNames(tools ?? [], kind)) offered.add(name);
    return tools;
  }

  async function callOfferedTool(name, input) {
    if (!noTools && offered.has(name)) return callTool(name, input);
    recordFailure(UNOFFERED_TOOL_FAILURE, name);
    return unofferedToolMessage(name);
  }

  return { offerTools, callOfferedTool, isOffered: name => offered.has(name) };
}
