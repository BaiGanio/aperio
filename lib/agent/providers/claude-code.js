import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { jsonSchemaToZodShape } from "../../providers/schema.js";
import { validateOutputSafe } from "../../helpers/validateOutput.js";
import { redactSecrets } from "../../helpers/redactSecrets.js";
import { SELF_MEMORY_TOOLS, SELF_WIKI_TOOLS } from "../tool-profiles.js";
import { TOOL_SEARCH_NAME } from "../host-tools/tool-search.js";
import { summarizeArgs } from "../toolActivity.js";
import logger from "../../helpers/logger.js";
import { withTurnContext } from "../user-turn.js";
import { resolveTurnStepLimit } from "../../tools/executor.js";
import { extractUserText } from "../turn-planner.js";
import { openProviderSession } from "../provider-session.js";
import {
  autoFetchedPreamble, collectAutoFetchedContext, earlierTurnsContext, findForwardedUserMsg, rememberAnswer, unseenTurnsContext,
} from "../forwarded-turn.js";
import { readSandboxAsk } from "../../helpers/sandboxAsk.js";

// Aperio's own MCP tools are bridged into the SDK as `mcp__aperio__<name>`
// (see sdkServer below) and already flow through callToolHooked inside the
// bridge handler — that hook emits its own tool_start/tool_result. Only
// built-in SDK tools (Bash, WebFetch, Read, …) lack any card at all, so the
// synthesis below is keyed to exclude this prefix; matching by name here is
// exactly what prevents the double-card the plan's Risks section warns about.
const APERIO_TOOL_PREFIX = "mcp__aperio__";

// T-R5 cross-check (2026-07-27): with no skill match and no extraSystem, the
// SDK's own `claude_code` preset was the *only* identity the model had — it
// answered like a generic coding CLI ("what would you like help with?")
// instead of using an Aperio tool's results to answer the user's actual
// question. This nudge is deliberately narrow (not Aperio's full persona —
// see the getSkillsBlock comment below on why the full identity isn't sent)
// so it adds a task-completion instruction without fighting the preset.
// Always present in systemAppend (below), so exported for direct test
// assertions rather than re-deriving the string in the test file.
function withoutSandboxAsk(result) {
  const ask = readSandboxAsk(result);
  if (!ask) return result;
  if (ask.kind === "run") return "Not run: this machine has no OS sandbox, and this provider cannot ask the user to allow each script. Use another provider, or set APERIO_SANDBOX=off.";
  const paths = ask.paths.map(({ path }) => path).join(", ");
  return `${ask.output}\n\n⚠️ The sandbox blocked ${paths}: it is outside the allowed folders. This provider cannot ask the user; tell them to add the folder in Settings → Allowed folders.`;
}

export const TOOL_RESULT_NUDGE = "You have Aperio's own tools (mcp__aperio__*) for the user's personal memory, documents, and data. When a tool call returns results, use them to answer the user's question directly and completely in this same turn — don't just describe what you found or ask what to do next unless the request is genuinely ambiguous. Your extended thinking already shows the user your plan and what you're about to do — do not restate it as a visible sentence before the answer (e.g. \"Let me pull those directly\" or \"I already have X, now I need Y\"); begin the visible response with the answer itself.";

function summarizeToolResultBlock(block) {
  const text = typeof block.content === "string"
    ? block.content
    : Array.isArray(block.content)
      ? block.content.filter(b => b.type === "text").map(b => b.text).join("\n")
      : "";
  const trimmed = text.trim();
  const ok = !block.is_error;
  if (!trimmed) return { ok };
  const line = trimmed.split("\n").find(l => l.trim()) ?? "";
  return { ok, summary: line.length > 80 ? line.slice(0, 79) + "…" : line };
}

function toSdkContent(result) {
  if (typeof result === "string") return [{ type: "text", text: redactSecrets(result) || "No result" }];
  if (Array.isArray(result)) {
    return result.map(block =>
      block.type === "image"
        ? { type: "image", source: block.source }
        : { type: "text", text: redactSecrets(block.text ?? "") }
    );
  }
  return [{ type: "text", text: "No result" }];
}

function mapUsage(u, thinkingTokens = 0) {
  return {
    input_tokens: u?.input_tokens ?? 0,
    output_tokens: u?.output_tokens ?? 0,
    thinking_tokens: thinkingTokens,
    cache_read_input_tokens: u?.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: u?.cache_creation_input_tokens ?? 0,
  };
}

// Anthropic MessageParam content for the outgoing turn: text blocks are
// redacted (PRIVACY-01, subscription egress), image blocks are passed through
// unchanged — imageHandler.js already emits the exact {type:"image",
// source:{type:"base64",...}} shape the SDK expects. A plain-string message
// (the common case, no attachments) stays a string rather than a
// single-element block array — smaller diff, and MessageParam accepts either.
function buildUserContent(lastUserMsg) {
  if (typeof lastUserMsg?.content === "string") return redactSecrets(lastUserMsg.content);
  const blocks = Array.isArray(lastUserMsg?.content) ? lastUserMsg.content : [];
  return blocks.map(block =>
    block.type === "text" ? { type: "text", text: redactSecrets(block.text ?? "") } : block
  );
}

function withLeadingText(userContent, text) {
  if (!text) return userContent;
  if (typeof userContent === "string") return text + userContent;
  return [{ type: "text", text }, ...userContent];
}

function failureText({ subtype, errors = [], result }) {
  if (subtype === "error_max_turns") return "⚠️ Claude Code reached the step limit for one answer (APERIO_TURN_MAX_TOOL_STEPS). Write \"continue\" to go on.";
  return `⚠️ Claude Code provider error: ${errors.filter(Boolean).join("; ") || result || subtype}`;
}

const isMissingSession = text => /No conversation found/i.test(text ?? "");

// query()'s async-iterable prompt form: exactly one SDKUserMessage carrying
// this turn's full content (text + any images) — Aperio doesn't replay
// history through this channel, the SDK's own session `resume` already
// carries prior turns.
async function* buildPromptIterable(content) {
  yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
}

export async function runClaudeCodeLoop(messages, emitter, opts = {}, getAbort, setAbort, ctx) {
  const { provider, callTool, mcpTools, claudeCodeState, nextToolSeq, state } = ctx;
  const session = openProviderSession({
    opts, providerName: "claude-code", state: claudeCodeState,
    getProviderSessionId: ctx.getProviderSessionId, updateProviderSessionId: ctx.updateProviderSessionId,
  });

  const lastUserMsg = findForwardedUserMsg(messages);
  const fetchedPreamble = autoFetchedPreamble(collectAutoFetchedContext(messages, lastUserMsg));

  const sdkTools = (opts.noTools ? [] : mcpTools ?? [])
    .filter(t => !SELF_MEMORY_TOOLS.has(t.name) && !SELF_WIKI_TOOLS.has(t.name) && t.name !== TOOL_SEARCH_NAME)
    .map(t => tool(
      t.name, t.description ?? "", jsonSchemaToZodShape(t.inputSchema),
      async (args) => {
        const result = await callTool(t.name, args);
        return { content: toSdkContent(withoutSandboxAsk(result)) };
      }
    ));
  const buildPrompt = (resumeId) => {
    const history = resumeId ? unseenTurnsContext(messages, lastUserMsg, provider.name) : earlierTurnsContext(messages, lastUserMsg);
    const lead = (history ? `${history}\n\n---\n\n## Current user request\n` : "") + fetchedPreamble;
    return buildPromptIterable(withLeadingText(buildUserContent(withTurnContext(lastUserMsg)), lead));
  };

  const skillsBlock = ctx.getSkillsBlock?.(lastUserMsg ? extractUserText(lastUserMsg) : "", opts.lang, messages) || "";
  const systemAppend = redactSecrets([TOOL_RESULT_NUDGE, skillsBlock, opts.extraSystem].filter(Boolean).join("\n\n---\n\n"));

  const subEnv = { ...process.env };
  delete subEnv.ANTHROPIC_API_KEY;

  let abortCtrl = getAbort?.();
  if (!abortCtrl) {
    abortCtrl = new AbortController();
    setAbort?.(abortCtrl);
  }

  emitter.send({ type: "stream_start" });

  let streamText = "";
  let finalText = "";
  let finalUsage = mapUsage(null);
  const pendingBuiltinTools = new Map();
  let realThinkingTokens = 0;

  const stepLimit = resolveTurnStepLimit();
  const queryOptions = {
    model: provider.model,
    ...(stepLimit > 0 ? { maxTurns: stepLimit + 1 } : {}),
    effort: "medium",
    tools: [],
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    settingSources: [],
    env: subEnv,
    abortController: abortCtrl,
    includePartialMessages: true,
  };

  if (process.env.APERIO_CLAUDE_CODE_CWD) queryOptions.cwd = process.env.APERIO_CLAUDE_CODE_CWD;

  if (systemAppend) {
    queryOptions.systemPrompt = { type: "preset", preset: "claude_code", append: systemAppend };
  }

  if (session.isolated) queryOptions.persistSession = false;

  const startQuery = (resumeId) => query({
    prompt: buildPrompt(resumeId),
    options: {
      ...queryOptions,
      mcpServers: { aperio: createSdkMcpServer({ name: "aperio", version: "1", tools: sdkTools }) },
      ...(resumeId ? { resume: resumeId } : {}),
    },
  });

  let resumed = Boolean(session.resumeId);
  async function* sessionEvents() {
    let missing = false;
    if (session.resumeId) {
      try {
        for await (const msg of startQuery(session.resumeId)) {
          missing = msg.type === "result" && Boolean(msg.errors?.some(isMissingSession));
          if (missing) break;
          yield msg;
        }
      } catch (err) {
        if (!isMissingSession(err.message)) throw err;
        missing = true;
      }
      if (!missing) return;
      resumed = false;
      logger.warn("[claude-code] the saved session is gone; starting a new one with the chat history");
    }
    yield* startQuery(null);
  }

  let answered = false;
  let failure = null;
  try {
    for await (const msg of sessionEvents()) {
      if (msg.type === "system" && msg.subtype === "init") {
        const label = resumed ? " (resumed)" : " (new)";
        logger.info(`[claude-code] session_id: ${msg.session_id}${label}`);
        session.remember(msg.session_id);
      }

      if (msg.type === "stream_event") {
        const ev = msg.event;
        if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") {
          emitter.send({ type: "token", text: ev.delta.text });
          streamText += ev.delta.text;
        }
        if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
          const toolName = ev.content_block.name.replace(/^mcp__aperio__/, "");
          emitter.send({ type: "tool", name: toolName });
        }
        if (ev.type === "content_block_start" && ev.content_block?.type === "thinking") {
          if (state) state.thinks = true;
        }
        if (ev.type === "message_delta" && ev.usage?.output_tokens_details) {
          realThinkingTokens = ev.usage.output_tokens_details.thinking_tokens ?? realThinkingTokens;
        }
      }

      if (msg.type === "assistant" && Array.isArray(msg.message?.content)) {
        for (const block of msg.message.content) {
          if (block.type !== "tool_use" || block.name.startsWith(APERIO_TOOL_PREFIX)) continue;
          const seq = nextToolSeq();
          pendingBuiltinTools.set(block.id, { seq, name: block.name });
          emitter.send({ type: "tool_start", seq, name: block.name, arg: summarizeArgs(block.name, block.input || {}) });
        }
      }

      if (msg.type === "user" && Array.isArray(msg.message?.content)) {
        for (const block of msg.message.content) {
          if (block.type !== "tool_result") continue;
          const pending = pendingBuiltinTools.get(block.tool_use_id);
          if (!pending) continue;
          pendingBuiltinTools.delete(block.tool_use_id);
          emitter.send({ type: "tool_result", seq: pending.seq, name: pending.name, ...summarizeToolResultBlock(block) });
        }
      }

      if (msg.type === "result") {
        finalText = msg.result ?? streamText;
        answered = msg.subtype === "success" && !msg.is_error;
        finalUsage = mapUsage(msg.usage, realThinkingTokens);
        const cacheRead = msg.usage?.cache_read_input_tokens ?? 0;
        const cacheCreated = msg.usage?.cache_creation_input_tokens ?? 0;
        if (cacheRead > 0 || cacheCreated > 0) {
          logger.info(`[claude-code] cache: read=${cacheRead} created=${cacheCreated} input=${msg.usage?.input_tokens ?? 0}`);
        }
        if (msg.subtype !== "success") {
          logger.warn(`[claude-code] result subtype: ${msg.subtype}`);
        }
        if (!answered) failure = failureText(msg);
      }
    }
  } catch (err) {
    answered = false;
    logger.error("[claude-code] loop error:", err.message);
    failure ??= failureText({ errors: [err.message] });
  }

  const stopped = abortCtrl.signal.aborted;
  if (stopped) {
    answered = false;
    finalText = "";
  } else if (failure) {
    const gap = streamText ? "\n\n" : "";
    emitter.send({ type: "token", text: gap + failure });
    finalText = streamText + gap + failure;
  }

  for (const pending of pendingBuiltinTools.values()) {
    emitter.send({ type: "tool_result", seq: pending.seq, name: pending.name, ok: false });
  }
  pendingBuiltinTools.clear();

  const validatedText = validateOutputSafe(finalText, "claude-code");
  if (answered) rememberAnswer(messages, validatedText);
  emitter.send({ type: "stream_end", text: validatedText, usage: finalUsage, ...(answered || stopped ? {} : { failed: true }) });
  return validatedText;
}
