import { configOn } from "../../lib/config.js";
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, readdirSync } from "fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { resolve, basename, join, sep } from "path";
import { getActiveScratchDir, resolveScratchPath } from "../routes/paths.js";
import { createArtifactStore } from "../context/artifactStore.js";
import { restore } from "../privacy/redact.js";
import { installRedactionRelay } from "./redaction-relay.js";
import { installPlanLineFilter } from "./plan-line-filter.js";
import { createToolResultOffloader } from "../context/toolResultOffload.js";
import { createArtifactReader } from "../context/artifactRetrieval.js";
import { loadSkillIndex, getAlwaysOnSkills, injectSkill } from "../workers/skills.js";
import { resolveReasoningAdapter } from "../workers/reasoning.js";
import logger from "../helpers/logger.js";
import { resolveProvider, getRecommendedModel, isLocalProvider } from "../providers/index.js";
import { zodToJsonSchema } from "../providers/schema.js";
import { runAnthropicLoop } from "./providers/anthropic.js";
import { runLlamaCppLoop, warmLlamaCppCache } from "./providers/llamacpp.js";
import { isModelLoaded } from "../helpers/modelProgress.js";
import { vlmTimeoutMs } from "../helpers/llamacpp/constants.js";
import { officeCallTimeoutMs } from "../helpers/officeTimeouts.js";
import { runGeminiLoop } from "./providers/gemini.js";
import { runDeepSeekLoop } from "./providers/deepseek.js";
import { runClaudeCodeLoop } from "./providers/claude-code.js";
import { runCodexLoop } from "./providers/codex.js";
import { validateWrittenFile } from "../tools/validateWrittenFile.js";
import { clearProviderSessionId, getProviderSessionId, updateProviderSessionId } from "../helpers/sessions.js";
import { checkArgs, hintFromIssues, logToolRepairEvents } from "../tools/schemaCheck.js";
import { summarizeArgs, summarizeResult } from "./toolActivity.js";
import {
  WRITE_TOOLS, CONFIRM_TOOLS,
  MUTATION_FILE_TOOLS,
  SYNTHETIC_USER,
  isShellAllowedFor,
  capToolsForProvider,
  computeSchemaTokenCosts,
  filterVisionTools,
  filterSelfMemoryTools,
  filterPreExecutedTools,
  countUserTurns,
  isRetrievalQuestion,
  parseMemoriesRaw,
} from "./tool-profiles.js";
import { planTurnTools, extractUserText } from "./turn-planner.js";
import { createLoadedToolRegistry } from "./loaded-tools.js";
import { createMemoryContext } from "./memory-context.js";
import { buildWorkflowSuggestion } from "./workflow-detection.js";
import { buildLanguageDirective } from "./language.js";
import { createToolHooks } from "./tool-hooks.js";
import { createLifecycleRunner } from "./middleware.js";
import { normalizeAgentSpec } from "./spec.js";
import { assertSpecCanBeEnforced, createSpecPermissionGuard } from "./spec-permissions.js";
import { loadAgentBundle } from "./bundle.js";
import { isTaskShapedVisionRequest } from "../helpers/imageBridge.js";
import { modelCapabilitiesSync } from "../providers/model-capabilities.js";
import {
  appendTailToMessages,
  createModelContextMiddleware,
  MODEL_CONTEXT_MIDDLEWARE_NAMES,
} from "./model-context-middleware.js";
import {
  createPlanningState,
  createPlanningContextMiddleware,
  planningActive,
  repeatedSavedWorkflow,
} from "./planning-middleware.js";
import { stripPlanBlocks } from "./plan-block.js";
import {
  createLifecycleTrace,
  DEFAULT_LIFECYCLE_TRACE_LIMIT,
} from "./lifecycle-trace.js";
import { createToolCatalog } from "./mcp-connect.js";
import { createLocalHistory } from "./local-history.js";
import { askModel } from "./ask-model.js";
import { tagLastAssistant } from "./forwarded-turn.js";
import { CLOUD_CALL } from "../helpers/cloudCall.js";
import { ResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { createArtifactGeneratorTools } from "./host-tools/artifact-generators.js";
import { createToolSearchTool } from "./host-tools/tool-search.js";
import { createToolSearchRuntime } from "./tool-search-runtime.js";
import { LOAD_SKILL_NAME, createLoadSkillTool } from "./host-tools/load-skill.js";
import { createLoadSkillRuntime } from "./load-skill-runtime.js";
import { createSkillAdmin } from "./skill-admin.js";
import { persistAnswerArtifacts } from "./deliverables.js";
import { checkNoToolUse, checkSlowTurn } from "./turn-diagnostics.js";
import { runPreflight } from "./preflight.js";
import { appendRecall, appendTurnContext, recalledIdsIn, renderTurnContext } from "./user-turn.js";
import { createTokenCalibration, estimateTokens, scaleTokens } from "../memory/tokenCount.js";
import { applyTurnBudget, findLastUserMessage, mcpToolTokens, prefixTokens } from "./turn-budget.js";
import { imageTokenEstimate } from "../helpers/imageTokens.js";
import { BudgetError, estimateTotalTokens, hasImageContent } from "../context/trim.js";
import { summarizeTurns } from "../context/compact.js";
import { IDENTITY_FILE, IDENTITY_FILES } from "./identity-files.js";

// Re-exported for external consumers (tests import these via the lib/agent.js
// barrel rather than reaching into lib/providers/ or lib/agent/tool-profiles.js
// directly — verified via grep against tests/integration/agent.test.js before
// removing any of these; classifyDeliverable was the one name in this group
// with zero real importers through the barrel, so it alone was dropped).
export { getRecommendedModel, resolveProvider, zodToJsonSchema };
export { SYNTHETIC_USER, isRetrievalQuestion, parseMemoriesRaw };
export { persistAnswerArtifacts };

const DEFAULT_TOOL_TIMEOUT_MS = 60_000;
const TOOL_TIMEOUT_MS = {
  describe_image: vlmTimeoutMs,
  office_convert: officeCallTimeoutMs,
};

function buildCompatibilityAgentSpec({ clientName, providerConfig, persona, character }) {
  return normalizeAgentSpec({
    id: clientName,
    provider: {
      name: providerConfig?.name,
      model: providerConfig?.model,
    },
    identity: { persona },
    character,
    // Legacy createAgent() calls preserve current behavior: all dynamically
    // selected MCP tools remain eligible until callers pass an explicit spec.
    toolAllowlist: null,
  });
}

function resolveCreateAgentSpec({ spec, clientName, providerConfig, persona, character }) {
  if (spec) return normalizeAgentSpec(spec);
  return buildCompatibilityAgentSpec({ clientName, providerConfig, persona, character });
}


export async function createAgent({ root, version, clientName = "Aperio-agent", providerConfig = null, persona = null, character = null, spec = null, bundleDir = null, hostTools = [], mcpConnection = null, runtimeRoot = root, enforceSpecPermissions = false } = {}) {
  const baseAgentSpec = resolveCreateAgentSpec({ spec, clientName, providerConfig, persona, character });
  const bundleConfig = loadAgentBundle({
    root,
    bundleDir,
    baseSpec: baseAgentSpec,
    adminSpec: spec ? baseAgentSpec : null,
  });
  const agentSpec = bundleConfig.spec;
  const providerOverrides = {
    ...(providerConfig ?? {}),
    ...(agentSpec.provider.name ? { name: agentSpec.provider.name } : {}),
    ...(agentSpec.provider.model ? { model: agentSpec.provider.model } : {}),
  };
  const provider = resolveProvider(providerOverrides);
  const turnProvider = new AsyncLocalStorage();
  const providerListeners = new Set();
  const activeProvider = () => turnProvider.getStore() ?? provider;
  if (enforceSpecPermissions) assertSpecCanBeEnforced(provider.name);
  const checkSpecPermission = enforceSpecPermissions ? createSpecPermissionGuard(agentSpec, enforceSpecPermissions) : null;
  persona = agentSpec.identity.persona;
  character = agentSpec.character;
  // shellAllowed is kept in a mutable box so setProvider() can update it.
  const shellBox = { allowed: isShellAllowedFor() };
  // WS1 planning loop (agent-harness-epic): fail-safe and off by default —
  // see lib/agent/planning-middleware.js's header for why this is read once
  // here rather than per-turn (matches shellBox above).
  const planningEnabled = configOn("APERIO_AGENT_PLANNING");
  const localModelCaps = () => isLocalProvider(activeProvider().name) ? modelCapabilitiesSync(activeProvider().model) : {};
  const reasoningAdapter = resolveReasoningAdapter(provider.model, localModelCaps);
  const state = { thinks: reasoningAdapter.thinks === true, noTools: reasoningAdapter.noTools === true, toolWarningEmitted: false, noToolStreak: 0, slowTurnStreak: 0, slowTurnWarningEmitted: false, activeTurns: 0 };
  // Every model gets tools + the memory pointer now (2026-07-11 decision — no
  // more model-name capability gate). The only reason a model gets neither is
  // `noTools`: a reasoning adapter that declares the model toolless, or (for a
  // local llama.cpp model) its own chat template proving it can't render a
  // tools block — set from modelCapabilities().tools in the llamacpp provider.
  const modelIsCapable = () => !state.noTools;
  const personaTag = persona ? ` persona="${persona}"` : "";
  const characterTag = character ? ` character="${character}"` : "";
  logger.info(`[agent] model="${provider.model}" adapter="${reasoningAdapter.match}" thinks=${state.thinks} noTools=${state.noTools} shell=${shellBox.allowed}${personaTag}${characterTag}`);

  const FILES = IDENTITY_FILES;
  const idOverlayDir = resolve(root, "var", "id");
  const readIdFile = f => {
    for (const p of [resolve(idOverlayDir, f), resolve(root, "id", f)]) {
      try { return readFileSync(p, "utf-8"); } catch { continue; }
    }
    return "";
  };
  let whoamiContent = readIdFile(IDENTITY_FILE);
  let CACHED_PROMPT = FILES.map(readIdFile).join("\n\n");
  const reloadIdentity = () => {
    whoamiContent = readIdFile(IDENTITY_FILE);
    CACHED_PROMPT = FILES.map(readIdFile).join("\n\n");
    return whoamiContent;
  };
  const SPEC_IDENTITY_PROMPT = agentSpec.identity.prompt || "";
  const PERSONA_PROMPT = persona
    ? (() => { try { return readFileSync(resolve(root, "id", `whoami-${persona}.md`), "utf-8"); } catch { return ""; } })()
    : "";
  const CHARACTER_PROMPT = character
    ? (() => { try { return readFileSync(resolve(root, "id", "characters", `${character}.md`), "utf-8"); } catch (e) { logger.warn(`[agent] character "${character}" not found: ${e.message}`); return ""; } })()
    : "";
  const skillsDir   = resolve(root, "skills");
  const overlayDir  = resolve(root, "var", "skills");   // writable user overrides
  const agentSkillDirs = bundleConfig.skillDirs;
  let skillIndex    = loadSkillIndex(skillsDir, overlayDir, agentSkillDirs);
  const reloadSkills = () => { skillIndex = loadSkillIndex(skillsDir, overlayDir, agentSkillDirs); return skillIndex; };
  const skillAdmin = createSkillAdmin({
    getSkillIndex: () => skillIndex,
    reloadSkills,
    overlayDir,
  });
  const artifactStore = createArtifactStore({
    rootDir: resolve(runtimeRoot || process.cwd(), "var", "agent-artifacts"),
  });
  const offloadToolResult = createToolResultOffloader({
    artifactStore,
    tokenLimit: process.env.APERIO_TOOL_RESULT_OFFLOAD_TOKENS,
    byteLimit: process.env.APERIO_TOOL_RESULT_OFFLOAD_BYTES,
  });
  const readArtifact = createArtifactReader({ artifactStore });
  function buildProviderTag(p) {
    const label = p.name === "llamacpp" ? `llama.cpp (${p.model})` : p.name === "deepseek" ? `DeepSeek (${p.model})` : p.name === "gemini" ? `Google Gemini (${p.model})` : p.name === "claude-code" ? `Anthropic Claude via subscription (${p.model})` : `Anthropic Claude (${p.model})`;
    return `---\nYou are running as: ${label}\nIf asked which model or AI you are, answer accurately using the above.`;
  }

  const {
    mcp, mcpConnection: activeMcpConnection, ownsMcpConnection, mcpAuthToken,
    mcpTools, hostToolHandlers, coreHostToolNames, toolSchemas, allowedToolNames,
    anthropicByName, openaiByName, geminiByName,
  } = await createToolCatalog({
    root, clientName, version, provider,
    hostTools: [...createArtifactGeneratorTools(), createToolSearchTool((args, context) => toolSearch.runToolSearch(args, context)), createLoadSkillTool((args, context) => loadSkill.runLoadSkill(args, context)), ...hostTools],
    toolAllowlist: agentSpec.toolAllowlist,
    mcpConnection,
    runtimeRoot,
  });
  let mcpClosed = false;

  const turnCacheByMessages = new WeakMap();
  const loadedTools = createLoadedToolRegistry();
  const localHistory = createLocalHistory();
  const calibrationByMessages = new WeakMap();
  function tokenCalibrationFor(messages) {
    if (!calibrationByMessages.has(messages)) calibrationByMessages.set(messages, createTokenCalibration());
    return calibrationByMessages.get(messages);
  }
  function logInputTokenSample(sample) {
    if (!sample) return;
    const off = (((sample.predicted - sample.real) / sample.real) * 100).toFixed(1);
    logger.debug(`[tokens] provider=${ctx.provider.name} model=${ctx.provider.model} real=${sample.real} guess=${sample.guess} predicted=${sample.predicted} off=${off}% ratio=${sample.ratio.toFixed(3)}`);
  }
  let currentEmitter = null;
  // Emit the skills chip at most once per runAgentLoop call. The turnCache is
  // rebuilt whenever the cache key drifts (last-user-text from trimmed messages
  // vs. the raw payload, the post-loop getToolCount call, etc.), so an emit
  // guard living on that object re-fires for the same logical turn. Resetting
  // this flag at the start of each loop is the only stable "one turn" signal.
  let skillsEmittedThisLoop = false;
  let pendingForcedSkillNames = [];
  function ensureTurn(messages, userText, imageMessages) {
    const turnNum = countUserTurns(messages);
    const baseKey = `${turnNum}|${userText.length}|${userText.slice(0, 96)}`;
    const key = `${baseKey}|${loadedTools.namesFor(messages).length}`;
    const cached = turnCacheByMessages.get(messages);
    if (cached?.key === key) return cached;

    const replan = cached?.baseKey === baseKey;
    const inputs = replan ? cached.inputs : { pendingForcedSkillNames };
    const planned = planTurnTools(messages, userText, {
      turnNum,
      skillIndex,
      shellAllowed: shellBox.allowed,
      ...inputs,
      loadedToolNames: loadedTools.namesFor(messages),
      imageMessages,
    });
    for (const name of coreHostToolNames) planned.names.add(name);
    pendingForcedSkillNames = [];
    if (!replan && planned.notFound.length && currentEmitter) {
      currentEmitter.send({
        type: "skills_not_found",
        turn: turnNum,
        skills: planned.notFound,
      });
    }

    loadedTools.load(messages, [...planned.names].filter(name => toolSchemas.has(name)));
    const ordered = new Set(loadedTools.namesFor(messages).filter(name => planned.names.has(name)));
    const schemaTokenCosts = computeSchemaTokenCosts(ordered, openaiByName);
    const cappedNames = capToolsForProvider(ordered, activeProvider(), { schemaTokenCosts });
    if (cappedNames.size < ordered.size) {
      logger.info(`[tools] schema budget (${activeProvider().contextWindow} tok): capped tools ${ordered.size}→${cappedNames.size}`);
    }
    const specNames = allowedToolNames
      ? new Set([...cappedNames].filter(name => allowedToolNames.has(name)))
      : cappedNames;
    const turn = {
      key: `${baseKey}|${loadedTools.namesFor(messages).length}`, baseKey, inputs, turnNum, userText, names: specNames, skills: planned.skills,
      hasInlineImage: planned.hasInlineImage, standaloneVision: planned.standaloneVision, logged: false,
    };
    turnCacheByMessages.set(messages, turn);
    return turn;
  }
  function sendSkillCard(emitter, turnNum, skills, tokenScale = 1) {
    emitter.send({
      type: "skills_matched",
      turn: turnNum,
      skills: skills.map(s => ({ name: s.name, description: s.description || "", always: s.load === "always", tokens: estimateTokens((s.content || "").trim(), tokenScale), bytes: Buffer.byteLength(s.content || "", "utf8") })),
    });
  }

  function logTurnOnce(t, tokenScale = 1) {
    if (t.logged) return;
    const skillNames = (t.skills ?? []).map(s => s.name).join(",");
    const attachedCount = getSelectedTools(t).length;
    const planned = attachedCount === t.names.size ? "" : ` planned=${t.names.size}`;
    logger.debug(`[tools] turn=${t.turnNum} attached=${attachedCount}/${mcpTools.length} schemas${planned} (re-sent each turn — LLM APIs are stateless) skills=[${skillNames}]`);
    t.logged = true;
    if (!skillsEmittedThisLoop && currentEmitter && t.skills?.length) {
      sendSkillCard(currentEmitter, t.turnNum, t.skills, tokenScale);
      skillsEmittedThisLoop = true;
    }
  }

  const toolSearch = createToolSearchRuntime({
    mcpTools, toolSchemas, coreHostToolNames, loadedTools,
    isShellAllowed: () => shellBox.allowed,
    providerIsLocal: () => providerIsLocal(),
    modelIsCapable: () => modelIsCapable(),
    ensureTurn: (messages, userText) => ensureTurn(messages, userText),
    currentTurnFor: messages => turnCacheByMessages.get(messages),
    resolveToolNamesForTurn: turn => resolveToolNamesForTurn(turn),
  });
  const loadSkill = createLoadSkillRuntime({
    getSkillIndex: () => skillIndex,
    loadToolNames: (messages, names) => toolSearch.loadToolNames(messages, names),
    isOffered: () => toolSchemas.has(LOAD_SKILL_NAME) && modelIsCapable(),
  });

  function getBasePromptParts(lang = "en") {
    const langDirective = buildLanguageDirective(lang);
    const parts = langDirective ? [langDirective, CACHED_PROMPT] : [CACHED_PROMPT];
    const deferredToolPrompt = toolSearch.getDeferredToolPrompt();
    if (deferredToolPrompt) parts.push(deferredToolPrompt);
    const skillListPrompt = loadSkill.getSkillListPrompt();
    if (skillListPrompt) parts.push(skillListPrompt);
    if (SPEC_IDENTITY_PROMPT) parts.push(SPEC_IDENTITY_PROMPT);
    if (PERSONA_PROMPT) parts.push(PERSONA_PROMPT);
    if (CHARACTER_PROMPT) parts.push(CHARACTER_PROMPT);
    return parts;
  }

  function getSkillPrompts(turn) {
    const parts = [];
    const injected = new Set();
    for (const s of turn.skills ?? []) {
      if (injected.has(s.name)) continue;
      if (s.dependsOn && injected.has(s.dependsOn)) {
        parts.push(s.content);
      } else {
        parts.push(injectSkill(s, skillIndex));
        if (s.dependsOn) injected.add(s.dependsOn);
      }
      injected.add(s.name);
    }
    return parts;
  }

  function imageHintParts(messages) {
    const hasImage = messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === "image"));
    if (!hasImage) return [];
    const parts = ["When describing or analyzing images, be thorough and detailed. Cover the key subjects, composition, colors, spatial relationships, text (if any), and any notable details. A single sentence is never enough — aim for a structured, multi-point breakdown."];
    const { name, model } = activeProvider();
    const providerVision = modelCapabilitiesSync(model, process.env, {
      provider: isLocalProvider(name) ? undefined : name,
    }).vision;
    if (providerVision && isTaskShapedVisionRequest(messages.at(-1)?.content?.find?.(b => b.type === "text")?.text ?? "", { hasImage: true })) {
      parts.push("TASK-SHAPED NATIVE VISION: the requested image is already inline and visible to you. Extract the requested fields directly from the pixels. Do not call read_image, preprocess_image, or describe_image; return the fields with exact visible text and mark any unreadable field as uncertain.");
    }
    return parts;
  }

  function finishSystemPrompt(parts, messages, extraSystem = "", { turnHints = true } = {}) {
    parts.push(buildProviderTag(activeProvider()));
    if (extraSystem) parts.push(extraSystem);
    if (turnHints) parts.push(...imageHintParts(messages));
    return parts.join("\n\n---\n\n");
  }

  function stablePromptParts(lang = "en") {
    return [...getBasePromptParts(lang), ...getMemoryPointers()];
  }

  function stableSystemPrompt(lang = "en") {
    return finishSystemPrompt(stablePromptParts(lang), [], "", { turnHints: false });
  }

  const getSystemPrompt = (userMessage = "", lang = "en", extraSystem = "", messages = []) => {
    const parts = [...getBasePromptParts(lang), ...getMemoryPointers()];
    const turn = ensureTurn(messages, userMessage);
    logTurnOnce(turn);
    parts.push(...getSkillPrompts(turn));
    return finishSystemPrompt(parts, messages, extraSystem);
  };

  // Skill-injection content only — no base identity/persona/memory-pointer
  // prompt. For providers that carry their own identity (codex's AGENTS.md,
  // claude-code SDK's `claude_code` preset), appending the full getSystemPrompt
  // output would duplicate/conflict with that identity every turn; this gives
  // them the same skill match + `skills_matched` chip (via the shared
  // ensureTurn/logTurnOnce path every other provider uses) without it.
  const getSkillsBlock = (userMessage = "", lang = "en", messages = []) => {
    const turn = ensureTurn(messages, userMessage);
    logTurnOnce(turn);
    const skillList = activeProvider().name === "codex" ? loadSkill.getSkillFileListPrompt() : loadSkill.getSkillListPrompt();
    return [skillList, ...getSkillPrompts(turn)].filter(Boolean).join("\n\n---\n\n");
  };

  // Self-memory is strictly local-only: on a cloud provider the self_* tools are
  // never even offered (the handlers also refuse, but this keeps them off the
  // wire entirely so they cost no schema tokens and can't be attempted).
  const providerIsLocal = () => isLocalProvider(activeProvider().name);
  function resolveToolNames(messages, userText) {
    const t = ensureTurn(messages, userText);
    logTurnOnce(t);
    return resolveToolNamesForTurn(t);
  }

  function resolveToolNamesForTurn(t) {
    const local = providerIsLocal();
    const visionFiltered = filterVisionTools(t.names, {
      hasInlineImage: t.hasInlineImage,
      standaloneVision: t.standaloneVision,
      providerIsLocal: local,
      modelHandlesInlineImage: modelCapabilitiesSync(ctx.provider?.model, process.env, {
        provider: isLocalProvider(ctx.provider?.name) ? undefined : ctx.provider?.name,
      }).vision,
    });
    return filterSelfMemoryTools(visionFiltered, { providerIsLocal: local });
  }

  function llamaToolLayoutSource() {
    const names = toolSearch.baseToolNames();
    return {
      baseNames: allowedToolNames ? names.filter(name => allowedToolNames.has(name)) : names,
      declOf: name => openaiByName.get(name),
    };
  }

  function getSelectedTools(turn) {
    if (!modelIsCapable()) return [];
    const names = resolveToolNamesForTurn(turn);
    const byName = new Map(mcpTools.map(tool => [tool.name, tool]));
    return [...names].map(name => byName.get(name)).filter(Boolean);
  }

  function getAnthropicTools(userText, messages) {
    if (!modelIsCapable()) return [];
    const names = resolveToolNames(messages, userText);
    return [...names].map(name => anthropicByName.get(name)).filter(Boolean);
  }
  function getOpenAiTools(userText, messages) {
    if (!modelIsCapable()) return [];
    const names = resolveToolNames(messages, userText);
    return [...names].map(name => openaiByName.get(name)).filter(Boolean);
  }
  function getGeminiTools(userText, messages) {
    if (!modelIsCapable()) return [{ functionDeclarations: [] }];
    const names = resolveToolNames(messages, userText);
    return [{ functionDeclarations: [...names].map(name => geminiByName.get(name)).filter(Boolean) }];
  }

  function createPrepareModelContext(emitter, lifecycleTrace, planningState = null, onModelContextShed = null, untrimmedMessages = null, calibration, { summarize = null, isStopped = () => false, recallAgain = () => null } = {}) {
    const middleware = [
      ...createModelContextMiddleware({
        getMemoryPointers,
        ensureTurn,
        logTurnOnce,
        getSkillPrompts,
        getSelectedTools,
        untrimmedMessages,
      }),
      ...(planningState
        ? [createPlanningContextMiddleware({
            state: planningState,
            emitter,
            logger,
            getToolNames: () => new Set(mcpTools.map(t => t.name)),
          })]
        : []),
    ];
    const runner = createLifecycleRunner(middleware, { trace: lifecycleTrace });
    return async function prepareModelContext({
      messages,
      observedInputTokens = 0,
      lang = "en",
      extraSystem = "",
      providerLabel = "",
      userTextRole = "user",
    }) {
      const tokenScale = calibration.ratio;
      const reasoning = Boolean(ctx.provider.reasoningInContext);
      const imageTokens = imageTokenEstimate(ctx.provider.name);
      const afterModelResult = await runner.run("afterModel", { messages, tailAppend: [] });
      const prepared = await runner.run("beforeModel", {
        messages,
        observedInputTokens,
        tokenScale,
        countReasoning: reasoning,
        imageTokens,
        contextWindow: ctx.provider.contextWindow,
        providerLabel,
        userTextRole,
        promptParts: getBasePromptParts(lang),
        tailAppend: afterModelResult.request.tailAppend ?? [],
      });
      const request = prepared.request;
      const selected = await runner.run("selectTools", {
        messages: request.messages,
        userText: request.userText,
        turn: request.turn,
        tools: [],
      });
      const skillPromptParts = request.skillPromptParts ?? [];
      const stable = providerIsLocal();
      const fixedParts = stablePromptParts(lang);
      const systemParts = stable ? request.promptParts.filter(part => fixedParts.includes(part)) : request.promptParts;
      const systemPromptFor = parts => finishSystemPrompt([...parts], messages, stable ? "" : extraSystem, { turnHints: !stable });
      const toolTokens = mcpToolTokens(selected.request.tools);
      async function finish({ scale, overBudget = false }) {
        const { dropped } = await applyTurnBudget(messages, {
          contextWindow: ctx.provider.contextWindow,
          prefixTokens: scaleTokens(prefixTokens(systemPromptFor(request.promptParts), toolTokens), scale),
          scale,
          reasoning,
          imageTokens,
          overBudget,
          emitter,
          logger,
          label: providerLabel,
          onShed: onModelContextShed,
          summarize,
          isStopped,
        });
        const lastUser = findLastUserMessage(messages, userTextRole);
        const lostMemories = dropped && lastUser ? recallAgain(messages) : null;
        if (lostMemories) appendRecall(lastUser, lostMemories);
        if (stable && lastUser) {
          const turnParts = request.promptParts.filter(part => !fixedParts.includes(part));
          appendTurnContext(lastUser, [extraSystem, ...turnParts, ...imageHintParts([lastUser])], messages);
        }
        const renderedMessages = renderTurnContext(appendTailToMessages([...messages], request.tailAppend, lastUser));
        const systemPrompt = systemPromptFor(systemParts);
        const inputTokenGuess = hasImageContent(renderedMessages)
          ? 0
          : prefixTokens(systemPrompt, toolTokens) + estimateTotalTokens(renderedMessages, 1, { reasoning });
        calibration.expect(inputTokenGuess);
        return {
          messages: renderedMessages,
          userText: request.userText,
          systemPrompt,
          inputTokenGuess,
          systemPromptNoSkills: !stable && skillPromptParts.length
            ? systemPromptFor(request.promptParts.filter(part => !skillPromptParts.includes(part)))
            : null,
          tools: selected.request.tools,
          toolLayout: llamaToolLayoutSource(),
          hwm: request.hwm,
          pct: request.pct,
          dropped,
          middlewareNames: MODEL_CONTEXT_MIDDLEWARE_NAMES,
          async trimAgain(measuredScale) {
            try {
              return await finish({ scale: measuredScale, overBudget: true });
            } catch (err) {
              if (!(err instanceof BudgetError)) throw err;
              return null;
            }
          },
        };
      }
      return finish({ scale: tokenScale });
    };
  }

  const SELF_WRITE_TOOLS   = new Set(["self_remember", "self_update", "self_forget"]);
  // callTool is a hoisted function declaration (referenceable here); providerIsLocal
  // just above and modelIsCapable near the top of this closure are both already
  // initialized by this point in createAgent()'s synchronous execution order.
  const memoryCtx = createMemoryContext({ callTool, modelIsCapable, providerIsLocal, logger });
  function getMemoryPointers() {
    return [memoryCtx.getSessionMemCtx(), providerIsLocal() ? memoryCtx.getSelfMemCtx() : ""].filter(Boolean);
  }

  async function callTool(name, input, meta, { onRawResult, hostContext, onProgress, signal } = {}) {
    const args = input?.parameters !== undefined ? input.parameters : (input ?? {});
    if (args.__parse_error__) {
      logger.error(`[callTool] ${name} — skipped due to JSON parse error in args`);
      return `❌ ${args.__parse_error__}`;
    }
    const refusal = await checkSpecPermission?.(name, args);
    if (refusal) return refusal;
    const callMeta = providerIsLocal() ? meta : { ...meta, [CLOUD_CALL]: true };
    const toolSchema = toolSchemas.get(name);
    const schemaIssues = checkArgs(args, toolSchema, name);
    const repairHint = () => hintFromIssues(name, schemaIssues, Object.keys(toolSchema?.properties ?? {}));
    let result;
    try {
      const hostHandler = hostToolHandlers.get(name);
      if (hostHandler) {
        result = await hostHandler(args, hostContext);
        logToolRepairEvents({ model: activeProvider().model, tool: name, issues: schemaIssues, callErrored: false });
        if (result && typeof result === "object" && typeof result.text === "string" && "structuredContent" in result) {
          await onRawResult?.(result);
          return result.text;
        }
        return typeof result === "string" ? result : JSON.stringify(result);
      }
      result = await mcp.callTool(
        {
          name, arguments: args,
          ...(callMeta ? { _meta: callMeta } : {}),
        },
        undefined,
        {
          timeout: TOOL_TIMEOUT_MS[name]?.() ?? DEFAULT_TOOL_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
          ...(onProgress ? { onprogress: onProgress, resetTimeoutOnProgress: true } : {}),
        },
      );
    } catch (err) {
      if (signal?.aborted) return `❌ Stopped (${name}): the user stopped this turn. The tool may have done a part of its work.`;
      logToolRepairEvents({ model: activeProvider().model, tool: name, issues: schemaIssues, callErrored: true });
      logger.error(`[callTool] ${name} failed:`, err);
      const hint = repairHint();
      return `❌ Tool error (${name}): ${err.message}` + (hint ? `\n${hint}` : "");
    }
    logToolRepairEvents({ model: activeProvider().model, tool: name, issues: schemaIssues, callErrored: !!result?.isError });
    if (SELF_WRITE_TOOLS.has(name)) await memoryCtx.refreshSelfMemCtx();
    await onRawResult?.(result);
    const text = result.content?.find(c => c.type === "text")?.text ?? "";
    const image = result.content?.find(c => c.type === "image");
    if (image?.data) {
      const blocks = [];
      if (text) blocks.push({ type: "text", text });
      blocks.push({ type: "image", source: { type: "base64", media_type: image.mimeType ?? "image/jpeg", data: image.data } });
      return blocks;
    }
    if (result?.isError) { const hint = repairHint(); return (text || "No result") + (hint ? `\n${hint}` : ""); }
    return text || "No result";
  }

  // Invalidates one session's doc_batch dedup cache (lib/docgraph/retrieval.js's
  // sessionReadFacts) inside the MCP child process. Deliberately NOT a
  // callTool()/"tools/call" round trip: every registered MCP tool is
  // discoverable via tools/list() by ANY client connected to the child —
  // including runClaudeCodeLoop's own tool builder (which iterates the full
  // mcpTools catalog, not the per-turn profile-filtered subset) and Codex,
  // which spawns and talks to its OWN separate mcp/index.js child directly,
  // fully bypassing this app's tool-profile filtering. A tool named
  // "docgraph_clear_session_cache" would therefore be a real, model-callable
  // tool on both of those providers no matter what lib/agent/tool-profiles.js
  // says (llamacpp-multiturn-latency.md Step 3 review, round 5, P2). Using a
  // custom JSON-RPC method outside the Tools capability entirely (registered
  // on the low-level Server in mcp/index.js, called here via the SDK's
  // generic Protocol#request) makes it invisible to tools/list() for every
  // client, so no provider-specific filtering is needed anywhere.
  async function clearDocSessionCache(sessionId) {
    if (!sessionId) return;
    try {
      await mcp.request(
        { method: "aperio/clearDocSessionCache", params: { sessionId } },
        ResultSchema,
        { timeout: DEFAULT_TOOL_TIMEOUT_MS },
      );
    } catch (err) {
      logger.warn(`[agent] clearDocSessionCache(${sessionId}) failed:`, err.message);
    }
  }

  // Redeems a recall/self_recall redaction-map correlation id (Privacy Shield
  // redact mode, issue #531) for the actual placeholder → original PII map,
  // over the same custom-method side channel clearDocSessionCache above
  // uses — see mcp/index.js's registration and memoryHandlers.js's
  // takeRedactionMap() for why this can never be a real MCP tool result.
  // Best-effort: a failure here just means this turn's placeholders stay
  // unrestored, never that PII leaks anywhere it shouldn't.
  async function takeRedactionMap(correlationId) {
    if (!correlationId) return null;
    try {
      const result = await mcp.request(
        { method: "aperio/takeRedactionMap", params: { correlationId, token: mcpAuthToken } },
        ResultSchema,
        { timeout: DEFAULT_TOOL_TIMEOUT_MS },
      );
      return result?.redactionMap ?? null;
    } catch (err) {
      logger.warn(`[agent] takeRedactionMap(${correlationId}) failed:`, err.message);
      return null;
    }
  }

  async function sandboxDecision(id, choice) {
    const result = await mcp.request(
      { method: "aperio/sandboxDecision", params: { id, choice, token: mcpAuthToken } },
      ResultSchema,
      { timeout: DEFAULT_TOOL_TIMEOUT_MS },
    );
    return { text: result?.text ?? "Done.", folder: result?.folder ?? null };
  }

  async function sandboxNetworkAnswer(id, choice) {
    return mcp.request(
      { method: "aperio/sandboxNetworkAnswer", params: { id, choice, token: mcpAuthToken } },
      ResultSchema,
      { timeout: DEFAULT_TOOL_TIMEOUT_MS },
    );
  }

  const claudeCodeState = { sessionId: null };
  const codexState = { sessionId: null };
  let lastLifecycleTrace = null;
  const ctx = {
    get provider() { return activeProvider(); }, callTool, getSystemPrompt, getSkillsBlock, getAnthropicTools, getOpenAiTools,
    getGeminiTools, reasoningAdapter, state, claudeCodeState, codexState,
    mcpTools, root, runtimeRoot, getActiveScratchDir, getProviderSessionId,
    updateProviderSessionId,
  };

  async function askAside(prompt, { lang, llamaLogSessionId }, getAbort) {
    const parent = getAbort()?.signal;
    let controller = null;
    const stop = () => controller?.abort();
    parent?.addEventListener("abort", stop);
    try {
      return await askModel(agentObj.runAgentLoop, prompt, {
        emitter: { send: () => {} },
        opts: { noTools: true, suppressThinking: true, isolatedProviderSession: true, lang, llamaLogSessionId },
        getAbort: () => controller,
        setAbort: (next) => {
          controller = next;
          if (parent?.aborted) stop();
        },
      });
    } finally {
      parent?.removeEventListener("abort", stop);
    }
  }

  const makeTurnHooks = createToolHooks({
    callTool, offloadToolResult, readArtifact,
    clearDocSessionCache,
    takeRedactionMap,
    summarizeArgs, summarizeResult,
    getActiveScratchDir, resolveScratchPath,
    validateWrittenFile, logger,
    WRITE_TOOLS, CONFIRM_TOOLS,
    existsSync, statSync, readdirSync,
    basename, join,
  });

  const agentObj = {
    provider, mcpTools, spec: agentSpec, bundle: bundleConfig.bundle, persona, character, artifactStore,
    getWhoamiContent() { return whoamiContent; },
    getMcpConnection() { return activeMcpConnection; },
    async close() {
      if (!ownsMcpConnection || mcpClosed) return;
      mcpClosed = true;
      await mcp.close();
    },
    saveWhoamiContent(content) {
      mkdirSync(idOverlayDir, { recursive: true });
      writeFileSync(resolve(idOverlayDir, IDENTITY_FILE), content, "utf-8");
      return reloadIdentity();
    },
    getSystemPrompt,
    getAnthropicTools,
    getOpenAiTools,
    getGeminiTools,
    getToolCount(userText, messages) {
      if (!modelIsCapable()) return 0;
      const names = resolveToolNames(messages, userText);
      return mcpTools.filter(t => names.has(t.name)).length;
    },
    get toolsEnabled() { return modelIsCapable(); },
    getLifecycleTrace() {
      if (!lastLifecycleTrace) {
        return {
          entries: Object.freeze([]),
          stats: Object.freeze({
            retained: 0,
            dropped: 0,
            limit: DEFAULT_LIFECYCLE_TRACE_LIMIT,
          }),
        };
      }
      return {
        entries: lastLifecycleTrace.entries(),
        stats: lastLifecycleTrace.stats(),
      };
    },
    ...skillAdmin,
    /** Call before a turn to force specific skills on the next ensureTurn() call.
     *  Used by wsHandler after parsing a /skill prefix from the user message. */
    setPendingForcedSkills(names) { pendingForcedSkillNames = names; },
    loadTools: (messages, names) => toolSearch.loadToolNames(messages, names),
    getStartupBreakdown() {
      const est = s => estimateTokens((s || "").trim());
      const schemaTokens = toolSearch.baseToolNames()
        .reduce((sum, name) => sum + est(JSON.stringify(openaiByName.get(name) ?? "")), 0);
      return {
        identity: est(CACHED_PROMPT),
        skills: getAlwaysOnSkills(skillIndex).map(s => ({ name: s.name, tokens: est(s.content) })),
        skillList: est(loadSkill.getSkillListPrompt()),
        memoryTokens: est(memoryCtx.getSessionMemCtx()) + est(memoryCtx.getSelfMemCtx()),
        toolSchemas: schemaTokens + est(toolSearch.getDeferredToolPrompt()),
      };
    },
    get THINKS() { return state.thinks; },
    getActiveTurnCount() { return state.activeTurns; },
    NO_TOOLS: state.noTools, reasoningAdapter, callTool, clearDocSessionCache, sandboxDecision, sandboxNetworkAnswer,
    resetProviderSession(aperioSessionId, key = "codex") {
      const shared = { codex: codexState, "claude-code": claudeCodeState }[key];
      if (shared) shared.sessionId = null;
      return clearProviderSessionId(aperioSessionId, key);
    },
    async runAgentLoop(messages, emitter, opts = {}, getAbort = () => null, setAbort = () => {}) {
      if (ctx.provider.notConfigured) {
        emitter.send({
          type: "error",
          text: "No AI provider is configured. Open Settings → Provider & Models to pick one " +
                "(llamacpp runs free on this machine), or set AI_PROVIDER in .env and restart.",
        });
        return "";
      }
      state.activeTurns++;
      const localTurn = providerIsLocal();
      try {
        if (!localTurn && localHistory.removeForCloud(messages)) await clearDocSessionCache(opts.docSessionId);
        currentEmitter = emitter;
        skillsEmittedThisLoop = false;
        const turnStartMs = Date.now();
        const toolCallMeta = opts.docSessionId ? { docSessionId: opts.docSessionId } : null;

        const calibration = tokenCalibrationFor(messages);
        const scratchDir = getActiveScratchDir();
        const sessionArtifactOwner = scratchDir ? basename(scratchDir) : opts.aperioSessionId;
        const artifactContext = {
          scope: opts.artifactScope ?? (sessionArtifactOwner ? "session" : "run"),
          ownerId: opts.artifactOwnerId ?? sessionArtifactOwner ?? randomUUID(),
          contextWindow: ctx.provider.contextWindow,
          get tokenScale() { return calibration.ratio; },
        };
        const lifecycleTrace = createLifecycleTrace();
        lastLifecycleTrace = lifecycleTrace;
        const planningState = createPlanningState({ requestPlans: planningEnabled });
        const lastRealUser = [...messages].reverse()
          .find(message => message.role === "user" && !message[SYNTHETIC_USER]);
        const hooks = makeTurnHooks(
          emitter,
          turnStartMs,
          artifactContext,
          lifecycleTrace,
          {
            userText: lastRealUser ? extractUserText(lastRealUser) : "",
            messages,
            redactionMap: opts.redactionMap,
            noTools: opts.noTools,
            getSignal: () => getAbort()?.signal,
            onSkillsLoaded: skills => sendSkillCard(emitter, countUserTurns(messages), skills, calibration.ratio),
          },
          planningState,
          toolCallMeta,
        );
        const { callToolHooked, surfaceScratchArtifacts,
                flushDownloadCards, verifyFileClaims, verifyCurrencyClaims, workflowSequence, redactionMap } = hooks;

        const preExecutedTools = new Set();
        const omitPreExecutedTools = (tools, kind) =>
          filterPreExecutedTools(tools, kind, preExecutedTools, { keepStable: providerIsLocal() });
        const finalizeTurnTools = (tools, kind) => hooks.offerTools(omitPreExecutedTools(tools, kind), kind);
        const onModelContextShed = async ({ dropped, droppedMessages, summary }) => {
          if (planningState && dropped) {
            planningState.processedMessageCount = Math.max(0, planningState.processedMessageCount - dropped);
          }
          if (opts.docSessionId) await clearDocSessionCache(opts.docSessionId);
          if (droppedMessages.length) await opts.onHistoryTrimmed?.(droppedMessages, summary);
        };
        let recallAgain = () => null;
        const prepareModelContext = createPrepareModelContext(
          emitter, lifecycleTrace, planningState, onModelContextShed, messages, calibration,
          {
            isStopped: () => Boolean(getAbort()?.signal?.aborted),
            recallAgain: history => recallAgain(history),
            summarize: async (turns, limits) => {
              try {
                return await summarizeTurns(turns, { ...limits, ask: prompt => askAside(prompt, opts, getAbort) });
              } finally {
                currentEmitter = emitter;
                skillsEmittedThisLoop = true;
                lastLifecycleTrace = lifecycleTrace;
              }
            },
          },
        );
        const hookedCtx = {
          ...ctx,
          callTool: AsyncLocalStorage.bind(hooks.callOfferedTool),
          nextToolSeq: hooks.nextToolSeq,
          observeInputTokens: real => logInputTokenSample(calibration.observe(real)),
          get tokenScale() { return calibration.ratio; },
          prepareModelContext: async request => {
            const prepared = await prepareModelContext(request);
            return {
              ...prepared,
              tools: finalizeTurnTools(prepared.tools, "mcp"),
            };
          },
          getAnthropicTools: (...args) => finalizeTurnTools(ctx.getAnthropicTools(...args), "anthropic"),
          getOpenAiTools: (...args) => finalizeTurnTools(ctx.getOpenAiTools(...args), "openai"),
          getGeminiTools: (...args) => finalizeTurnTools(ctx.getGeminiTools(...args), "gemini"),
          get mcpTools() { return finalizeTurnTools(ctx.mcpTools, "mcp"); },
        };

        ({ opts } = await runPreflight({
          messages, opts, provider: ctx.provider, mcpTools,
          callTool, callToolHooked,
          setActiveSearchScopes: hooks.setActiveSearchScopes,
          extractUserText, modelIsCapable, preExecutedTools,
          recallForTurn: async (query, seenIds) => {
            const found = await memoryCtx.recallForTurn(query, seenIds, hooks.absorbRedaction);
            if (!found) return null;
            const sentIds = recalledIdsIn(messages);
            const sentAnotherWay = [...seenIds].filter(id => !sentIds.has(id));
            recallAgain = history => found.blockWithout(new Set([...recalledIdsIn(history), ...sentAnotherWay]));
            return found.recalled;
          },
          planningState,
        }));
        planningState.processedMessageCount = messages.length;

        let finalText;
        const relay = installRedactionRelay(emitter, redactionMap, takeRedactionMap);
        const planLineFilter = planningActive(planningState) ? installPlanLineFilter(emitter) : null;
        try {
          if (ctx.provider.name === "anthropic") finalText = await runAnthropicLoop(messages, emitter, opts, getAbort, setAbort, hookedCtx);
          else if (ctx.provider.name === "gemini") finalText = await runGeminiLoop(messages, emitter, opts, getAbort, setAbort, hookedCtx);
          else if (ctx.provider.name === "deepseek") finalText = await runDeepSeekLoop(messages, emitter, opts, getAbort, setAbort, hookedCtx);
          else if (ctx.provider.name === "claude-code") finalText = await runClaudeCodeLoop(messages, emitter, opts, getAbort, setAbort, hookedCtx);
          else if (ctx.provider.name === "codex") finalText = await runCodexLoop(messages, emitter, opts, getAbort, setAbort, hookedCtx);
          else if (ctx.provider.name === "llamacpp") finalText = await runLlamaCppLoop(messages, emitter, opts, getAbort, setAbort, hookedCtx);
          else if (ctx.provider.name === "mock") {
            const { runMockLoop } = await import("../../tests/harness/mock-provider.js");
            finalText = await runMockLoop(messages, emitter, opts, getAbort, setAbort, hookedCtx);
          }
          else throw new Error(`Unknown AI_PROVIDER "${ctx.provider.name}"`);
        } catch (err) {
          if (!(err instanceof BudgetError)) throw err;
          logger.warn(`[agent] ${err.code}: ${err.message}`);
          emitter.send({ type: "error", code: err.code, text: err.message });
          return "";
        } finally {
          planLineFilter?.restore();
          await relay.drain();
        }
        if (planLineFilter) finalText = stripPlanBlocks(finalText);

        if (redactionMap.size) {
          finalText = restore(finalText, redactionMap);
          const lastMsg = messages[messages.length - 1];
          if (lastMsg?.role === "assistant") {
            const rawText = typeof lastMsg.content === "string"
              ? lastMsg.content
              : Array.isArray(lastMsg.content)
                ? lastMsg.content.filter(b => b?.type === "text" && typeof b.text === "string").map(b => b.text).join("")
                : "";
            const restoredText = restore(rawText, redactionMap);
            if (restoredText !== rawText) lastMsg._redactedDisplayText = restoredText;
          }
        }

        let answerArtifacts = [];
        if (typeof finalText === "string" && /```|<!doctype html|<html[\s>]|<svg[\s>]/i.test(finalText)) {
          try { answerArtifacts = persistAnswerArtifacts(finalText, getActiveScratchDir()); }
          catch (err) { logger.warn(`[agent] persistAnswerArtifacts failed: ${err.message}`); }
        }
        if (answerArtifacts.length && emitter) {
          emitter.send({ type: "answer_artifacts", files: answerArtifacts });
        }

        const currentTurn = turnCacheByMessages.get(messages);
        const currentTurnNames = currentTurn ? resolveToolNamesForTurn(currentTurn) : null;
        const hadMutationToolOffered = modelIsCapable() &&
          !!currentTurnNames && [...MUTATION_FILE_TOOLS].some(name => currentTurnNames.has(name));
        checkNoToolUse({
          state, provider: ctx.provider, emitter, finalText,
          toolCallCount: hooks.toolSeq.value,
          answerArtifactCount: answerArtifacts.length,
          noTools: opts.noTools,
          hadMutationToolOffered,
        });
        checkSlowTurn({ state, provider: ctx.provider, emitter });

        if (!opts.noTools && typeof finalText === "string" && finalText) {
          try { verifyFileClaims(finalText); } catch (err) {
            logger.error(`[verifyFileClaims] threw: ${err.message}`);
          }
        }
        if (typeof finalText === "string" && finalText) {
          try { verifyCurrencyClaims(finalText); } catch (err) {
            logger.error(`[verifyCurrencyClaims] threw: ${err.message}`);
          }
        }
        const workflowSuggestion = !opts.noTools && emitter && !repeatedSavedWorkflow(planningState, workflowSequence)
          ? buildWorkflowSuggestion(workflowSequence, 2, lastRealUser ? extractUserText(lastRealUser) : "")
          : null;
        if (workflowSuggestion) {
          logger.debug(`[agent] workflow detected: ${workflowSuggestion.names.join(" → ")}`);
          emitter.send(workflowSuggestion);
        }
        flushDownloadCards();
        return finalText;
      } finally {
        state.activeTurns--;
        localHistory.turnEnded(messages, localTurn);
      }
    },
    async handleRememberIntent(text, emitter) {
      try {
        const content = text.replace(/^remember\s+that\s*/i, "").trim();
        await callTool("remember", { type: "preference", title: content.substring(0, 60), content, source: `user · ${provider.model}` });
        emitter.send({ type: "tool", name: "remember" });
      }
      catch (err) { logger.error("handleRememberIntent failed:", err.message); }
    },
    async fetchMemories() { const raw = await callTool("recall", { limit: 50 }); return { raw, parsed: parseMemoriesRaw(raw) }; },
    async buildGreeting(lang = "en") {
      const preloadedMemCount = await memoryCtx.refreshSessionMemCtx();
      await memoryCtx.refreshSelfMemCtx();   // local-only; no-op on cloud
      const memCtx = memoryCtx.getSessionMemCtx();
      // Always a static, locale-aware line — instant, zero provider cost
      // (prompt-cache hygiene). This replaces the old model-generated,
      // continuity-aware greeting entirely,
      // for every session including persona/character ones; warmCache() below
      // fires a background request instead, to warm the KV cache rather than
      // to greet.
      let staticGreeting = "Hi! How can I help you today?";
      try {
        const localeFile = resolve(root, "public/locales", `${lang}.json`);
        const locale = JSON.parse(readFileSync(localeFile, "utf-8"));
        if (locale.agent_greeting_text) staticGreeting = locale.agent_greeting_text;
      } catch { /* fall back to English */ }
      return { memCtx, preloadedMemCount, staticGreeting };
    },
    async warmCache(lang = "en", getAbort = () => null, setAbort = () => {}, { force = false } = {}) {
      if (!providerIsLocal()) return false;
      const modelId = provider.requestModel || provider.model;
      if (!force && !(await isModelLoaded(modelId, provider.llamacppBaseURL))) return false;
      const systemPrompt = stableSystemPrompt(lang);
      const source = llamaToolLayoutSource();
      const layout = modelIsCapable() ? { base: source.baseNames.map(source.declOf).filter(Boolean), late: [] } : null;
      await warmLlamaCppCache(provider, systemPrompt, getAbort, setAbort, layout);
      return true;
    },
    onProviderChange(listener) {
      providerListeners.add(listener);
      return () => providerListeners.delete(listener);
    },
    setProvider(config) {
      const newProvider = resolveProvider(config);
      const newAdapter = resolveReasoningAdapter(newProvider.model, localModelCaps);
      for (const key of Object.keys(provider)) delete provider[key];
      Object.assign(provider, newProvider);
      agentObj.reasoningAdapter = newAdapter;
      ctx.reasoningAdapter = newAdapter;
      shellBox.allowed = isShellAllowedFor();
      state.thinks = newAdapter.thinks === true;
      state.noTools = newAdapter.noTools === true;
      // A new model may genuinely need loading, so re-arm the local-engine
      // preflight probe instead of carrying the previous model's "connected"
      // state.
      state.llamacppEverConnected = false;
      // Self-memory is local-only: drop the preloaded self-notes immediately when
      // switching to a cloud provider so they never reach a third-party model.
      // (Switching back to local repopulates on the next greeting/self-write.)
      if (!isLocalProvider(newProvider.name)) memoryCtx.clearSelfMemCtx();
      logger.info(`[agent] provider switched to "${newProvider.name}" model="${newProvider.model}"`);
      for (const listener of providerListeners) listener();
    },
  };
  const runTurn = agentObj.runAgentLoop;
  agentObj.runAgentLoop = async (...args) => {
    if (turnProvider.getStore()) return runTurn(...args);
    const pinned = { ...provider };
    try {
      const answer = await turnProvider.run(pinned, () => runTurn(...args));
      const [messages, , opts] = args;
      if (!opts?.isolatedProviderSession) tagLastAssistant(messages, pinned);
      return answer;
    } finally {
      if (provider.name === pinned.name && provider.model === pinned.model) provider.contextWindow = pinned.contextWindow;
    }
  };
  return agentObj;
}
