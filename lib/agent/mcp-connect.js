// MCP client startup + the per-provider tool catalogs derived from it.
//
// Extracted from lib/agent/index.js. This is one-shot setup: it runs once
// during createAgent(), returns a bag of immutable lookups, and shares no
// mutable state with the rest of the factory afterwards — the only live handle
// is `mcp` itself, which callTool() uses.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { randomUUID } from "node:crypto";
import { resolve } from "path";
import { envForToolProcess } from "../config-resolver.js";
import { isLocalProvider } from "../providers/index.js";
import { zodToJsonSchema } from "../providers/schema.js";

const STARTUP_LOG_CHARS = 8_000;

async function connectMcp({ root, clientName, version, provider, runtimeRoot = root }) {
  const providerIsLocal = isLocalProvider(provider.name);
  const mcpAuthToken = randomUUID();
  const transport = new StdioClientTransport({
    command: "node",
    args: ["--no-warnings=ExperimentalWarning", resolve(root, "mcp/index.js")],
    env: {
      ...envForToolProcess(),
      APERIO_PROC_ROLE: "mcp",
      APERIO_PROVIDER_LOCAL: providerIsLocal ? "1" : "0",
      APERIO_RUNTIME_ROOT: runtimeRoot,
      APERIO_MCP_AUTH_TOKEN: mcpAuthToken,
    },
    stderr: "pipe",
  });
  const mcp = new Client({ name: clientName, version });
  let startupLog = "";
  const keepStartupLog = chunk => { startupLog = (startupLog + chunk).slice(-STARTUP_LOG_CHARS); };
  transport.stderr?.on("data", keepStartupLog);
  try {
    await mcp.connect(transport);
    const { tools } = await mcp.listTools();
    transport.stderr?.off("data", keepStartupLog).resume();
    startupLog = "";
    return { mcp, tools, providerIsLocal, mcpAuthToken };
  } catch (err) {
    await new Promise(res => {
      if (!transport.stderr) return res();
      transport.stderr.on("end", res);
      transport.stderr.on("close", res);
      setTimeout(res, 300);
    });
    const detail = startupLog.trim();
    if (detail) err.message += `\n  ↳ MCP server output:\n${detail.split("\n").map(l => "    " + l).join("\n")}`;
    throw err;
  }
}

/**
 * Register main-process host tools alongside the MCP ones. Host tools run
 * in-process (no MCP round trip) but present an identical schema to the model.
 */
function registerHostTools(mcpTools, hostTools) {
  const hostToolHandlers = new Map();
  const hostToolSchemas = [];
  const coreHostToolNames = new Set();
  for (const tool of hostTools) {
    if (!tool?.name || typeof tool.handler !== "function") {
      throw new Error("Host tools require a name and handler function.");
    }
    const mcpTool = mcpTools.find((candidate) => candidate.name === tool.name);
    if (hostToolHandlers.has(tool.name) || (mcpTool && tool.override !== true)) {
      throw new Error(`Duplicate tool name: ${tool.name}`);
    }
    // Overrides inherit the MCP tool's authoritative schema. If a test fixture
    // or reduced MCP server does not advertise that tool, do not invent it.
    if (tool.override === true && !mcpTool) continue;
    hostToolHandlers.set(tool.name, tool.handler);
    if (tool.core === true) coreHostToolNames.add(tool.name);
    if (!mcpTool) {
      hostToolSchemas.push({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
      });
    }
  }
  return { hostToolHandlers, hostToolSchemas, coreHostToolNames };
}

/**
 * Connect MCP, merge in host tools, apply the AgentSpec allowlist, and
 * precompute the per-provider tool shapes (Anthropic / OpenAI / Gemini) plus
 * the normalized JSON schemas used to instrument tool-call arguments.
 */
export async function createToolCatalog({ root, clientName, version, provider, hostTools, toolAllowlist, mcpConnection = null, runtimeRoot = root }) {
  const providerIsLocal = isLocalProvider(provider.name);
  if (mcpConnection && mcpConnection.providerIsLocal !== providerIsLocal) {
    throw new Error("Cannot share an MCP connection across the local/cloud privacy boundary.");
  }
  const connection = mcpConnection ?? await connectMcp({ root, clientName, version, provider, runtimeRoot });
  const { mcp, tools, mcpAuthToken } = connection;
  const { hostToolHandlers, hostToolSchemas, coreHostToolNames } = registerHostTools(tools, hostTools);

  const allMcpTools = [...tools, ...hostToolSchemas];
  const allowedToolNames = Array.isArray(toolAllowlist) ? new Set(toolAllowlist) : null;
  const mcpTools = allowedToolNames
    ? allMcpTools.filter(tool => allowedToolNames.has(tool.name))
    : allMcpTools;

  // Normalized { type, properties, required } per tool, used to instrument
  // tool-call arguments against the declared schema (see lib/tools/schemaCheck.js).
  const toolSchemas = new Map(mcpTools.map(t => [t.name, zodToJsonSchema(t.inputSchema)]));
  const anthropicToolsAll = mcpTools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  const openaiToolsAll = mcpTools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: zodToJsonSchema(t.inputSchema) } }));
  const geminiDeclsAll = mcpTools.map(t => ({ name: t.name, description: t.description, parameters: zodToJsonSchema(t.inputSchema, { forGemini: true }) }));

  return {
    mcp,
    mcpConnection: connection,
    ownsMcpConnection: !mcpConnection,
    mcpAuthToken,
    mcpTools,
    hostToolHandlers,
    coreHostToolNames,
    toolSchemas,
    allowedToolNames,
    anthropicByName: new Map(anthropicToolsAll.map(t => [t.name, t])),
    openaiByName: new Map(openaiToolsAll.map(t => [t.function.name, t])),
    geminiByName: new Map(geminiDeclsAll.map(d => [d.name, d])),
  };
}
