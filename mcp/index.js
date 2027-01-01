import { McpServer }          from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RequestSchema }        from "@modelcontextprotocol/sdk/types.js";
import { z }                    from "zod";
import dotenv                   from "dotenv";
import { timingSafeEqual }      from "node:crypto";
import { fileURLToPath }        from "url";
import { dirname, resolve }     from "path";
import { getStore }             from "../db/index.js";
import { generateEmbedding, initEmbeddings, checkEmbeddingProvider } from "../lib/helpers/embeddings.js";
import { createEmbeddingQueue } from "../lib/helpers/embedding-queue.js";
import packageJson from "../package.json" with { type: "json" };
import logger from "../lib/helpers/logger.js";
import { configOn } from "../lib/config.js";
import { refreshSettingsBeforeTools } from "./allowed-folders.js";
import { refuseToolApprovals } from "./tool-approvals.js";
import { servesCloudModel, trackCalls } from "./call-context.js";
import { isMainModule } from "../lib/helpers/mainModule.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
// dotenv writes its logs via console.log (stdout), and stdout is the JSON-RPC
// channel for a stdio MCP server — a stray line there is a protocol violation
// for strict clients. `quiet: true` covers the normal injection line, but
// DOTENV_CONFIG_DEBUG (from the parent env OR the .env file, re-read after
// populate) overrides quiet, so silence console.log for the duration of the
// config call — dotenv's only stdout writer. dotenv is synchronous and this
// block awaits nothing, so nothing else can log during the patch window.
const originalConsoleLog = console.log;
console.log = () => {};
try {
  dotenv.config({ path: resolve(__dirname, "../.env"), quiet: true });
} finally {
  console.log = originalConsoleLog;
}

export async function createContext(store, opts) {
  let vectorEnabled = opts.vectorEnabled !== undefined ? opts.vectorEnabled : true;

  await checkEmbeddingProvider(store);

  try {
    const { listPendingStores } = await import("../lib/embeddings/reindex.js");
    const pending = await listPendingStores(store);
    if (pending.length) {
      console.error(
        `[aperio-mcp] ${pending.map(p => p.store_name).join(", ")} awaiting embedding reindex — ` +
        `serving full-text results for those stores. Run "npm run embeddings:reindex" or start the Aperio server to rebuild.`
      );
    }
  } catch {}

  await initEmbeddings(store, (text, inputType) =>
    vectorEnabled ? generateEmbedding(text, inputType) : null
  );

  const embeddingFn = (text, inputType) => vectorEnabled ? generateEmbedding(text, inputType) : null;
  const embeddingQueue = createEmbeddingQueue({ store, generateEmbedding: embeddingFn });
  const selfEmbeddingQueue = createEmbeddingQueue({
    store, generateEmbedding: embeddingFn, storeName: "self_memories",
    setEmbedding: (id, embedding) => store.setSelfEmbedding(id, embedding),
  });

  const startedForLocalModel = configOn("APERIO_PROVIDER_LOCAL");

  return {
    store,
    generateEmbedding: embeddingFn,
    vectorEnabled: () => vectorEnabled,
    embeddingQueue,
    selfEmbeddingQueue,
    get providerIsLocal() { return startedForLocalModel && !servesCloudModel(); },
  };
}

export async function startServer(opts = {}) {
  const store = opts.store || await getStore();
  if (!store) {
    logger.error("❌ MCP Error: Store failed to initialize.");
    if (process.env.NODE_ENV !== 'test') process.exit(1);
    throw new Error("Store failed");
  }

  const { applyConfigToEnv } = await import("../lib/config-resolver.js");
  await applyConfigToEnv(store, { reconcile: false });

  const ctx = await createContext(store, opts);

  const server = new McpServer({ name: packageJson.name, version: packageJson.version });

  const [
    { register: registerMemory },
    { register: registerSelfMemory },
    { register: registerSelfWiki },
    { register: registerFiles },
    { register: registerWeb },
    { register: registerImage },
    { register: registerShell },
    { register: registerOffice },
    { register: registerWiki },
    { register: registerCodegraph },
    { register: registerDocgraph },
    { register: registerGithub },
    { register: registerData },
    { register: registerDatabase },
    { register: registerExtraction },
    { register: registerSettings },
    { clearSessionCacheHandler },
    { takeRedactionMap },
  ] = await Promise.all([
    import("./tools/memory.js"),
    import("./tools/self-memory.js"),
    import("./tools/self-wiki.js"),
    import("./tools/files.js"),
    import("./tools/web.js"),
    import("./tools/image.js"),
    import("./tools/shell.js"),
    import("./tools/office.js"),
    import("./tools/wiki.js"),
    import("./tools/codegraph.js"),
    import("./tools/docgraph.js"),
    import("./tools/github.js"),
    import("./tools/data.js"),
    import("./tools/database.js"),
    import("./tools/extraction.js"),
    import("./tools/settings.js"),
    import("../lib/handlers/docgraph/docgraphHandlers.js"),
    import("../lib/handlers/memory/memoryHandlers.js"),
  ]);

  refreshSettingsBeforeTools(server, store);
  refuseToolApprovals(server);
  trackCalls(server);

  registerMemory(server, ctx);
  registerSelfMemory(server, ctx);
  registerSelfWiki(server, ctx);
  registerFiles(server, ctx);
  registerWeb(server, ctx);
  registerImage(server, ctx);
  registerShell(server);
  registerOffice(server);
  registerWiki(server, ctx);
  registerCodegraph(server, ctx);
  registerDocgraph(server, ctx);
  registerGithub(server, ctx);
  registerData(server, ctx);
  registerDatabase(server, ctx);
  registerExtraction(server, ctx);
  registerSettings(server, ctx);

  const ClearDocSessionCacheRequestSchema = RequestSchema.extend({
    method: z.literal("aperio/clearDocSessionCache"),
    params: z.object({ sessionId: z.string() }).passthrough(),
  });
  server.server.setRequestHandler(ClearDocSessionCacheRequestSchema, async (request) => {
    await clearSessionCacheHandler(ctx, request.params);
    return { ok: true };
  });

  const MCP_AUTH_TOKEN = process.env.APERIO_MCP_AUTH_TOKEN || null;
  function isAuthorizedForRedactionMap(token) {
    if (!MCP_AUTH_TOKEN || typeof token !== "string") return false;
    const expected = Buffer.from(MCP_AUTH_TOKEN);
    const actual = Buffer.from(token);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
  const TakeRedactionMapRequestSchema = RequestSchema.extend({
    method: z.literal("aperio/takeRedactionMap"),
    params: z.object({ correlationId: z.string(), token: z.string() }).passthrough(),
  });
  server.server.setRequestHandler(TakeRedactionMapRequestSchema, async (request) => {
    if (!isAuthorizedForRedactionMap(request.params.token)) {
      logger.warn("[mcp] rejected aperio/takeRedactionMap: missing or invalid auth token");
      return { redactionMap: {} };
    }
    return { redactionMap: takeRedactionMap(request.params.correlationId) ?? {} };
  });

  const SandboxDecisionRequestSchema = RequestSchema.extend({
    method: z.literal("aperio/sandboxDecision"),
    params: z.object({ id: z.string(), choice: z.enum(["once", "folder", "deny"]), token: z.string() }).passthrough(),
  });
  server.server.setRequestHandler(SandboxDecisionRequestSchema, async (request) => {
    if (!isAuthorizedForRedactionMap(request.params.token)) {
      logger.warn("[mcp] rejected aperio/sandboxDecision: missing or invalid auth token");
      return { text: "❌ Not authorized. Nothing ran again." };
    }
    const { decideSandboxAsk } = await import("./tools/shell/sandboxAsk.js");
    return decideSandboxAsk(request.params.id, request.params.choice);
  });

  const SandboxNetworkAnswerRequestSchema = RequestSchema.extend({
    method: z.literal("aperio/sandboxNetworkAnswer"),
    params: z.object({ id: z.string(), choice: z.enum(["once", "always", "deny"]), token: z.string() }).passthrough(),
  });
  server.server.setRequestHandler(SandboxNetworkAnswerRequestSchema, async (request) => {
    if (!isAuthorizedForRedactionMap(request.params.token)) {
      logger.warn("[mcp] rejected aperio/sandboxNetworkAnswer: missing or invalid auth token");
      return { ok: false, text: "Not authorized." };
    }
    const { answerNetworkAsk } = await import("./tools/shell/netAsk.js");
    return answerNetworkAsk(request.params.id, request.params.choice, { store: ctx.store });
  });

  const transport = opts.transport || new StdioServerTransport();
  await server.connect(transport);  
  
  logger.info(`✨ ${packageJson.name} MCP server ${packageJson.version} running`);
  
  return { server, transport };
}

// Execution Guard
if (isMainModule(import.meta.url) && process.env.NODE_ENV !== 'test') {
  startServer().catch(err => {
    // Write to stderr, NOT the logger: logger emits on stdout, which for an MCP
    // stdio server is the JSON-RPC channel — logging a fatal there both corrupts
    // the protocol and hides the cause from the parent. stderr is captured by the
    // parent transport and surfaced in createAgent's thrown error.
    process.stderr.write(`Failed to start MCP server: ${err?.stack || err?.message || err}\n`);
    process.exit(1);
  });
}
