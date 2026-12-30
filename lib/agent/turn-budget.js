import { configNumber } from "../config.js";
import { estimateTokens } from "../memory/tokenCount.js";
import { zodToJsonSchema } from "../providers/schema.js";
import { imageTokenEstimate } from "../helpers/imageTokens.js";
import { attachSummary } from "../context/compact.js";
import { capStoredToolResults, ctxPct, estimateTotalTokens, fitHistory, planBudget, shortenCurrentTurn } from "../context/trim.js";

export function turnBudgetSettings() {
  return {
    trimAtPct: configNumber("CONTEXT_TRIM_AT_PCT", { max: 100 }),
    trimToPct: configNumber("CONTEXT_TRIM_TO_PCT", { max: 100 }),
    outputReserve: configNumber("CONTEXT_OUTPUT_RESERVE"),
    toolResultPct: configNumber("CONTEXT_TOOL_RESULT_PCT", { max: 100 }),
  };
}

const schemaTokens = new Map();

export function mcpToolTokens(tools) {
  return tools.reduce((sum, tool) => {
    const key = `${tool.name}\0${tool.description ?? ""}`;
    if (!schemaTokens.has(key)) {
      schemaTokens.set(key, estimateTokens(JSON.stringify({
        name: tool.name, description: tool.description, parameters: zodToJsonSchema(tool.inputSchema),
      })));
    }
    return sum + schemaTokens.get(key);
  }, 0);
}

export function prefixTokens(systemPrompt, toolTokens) {
  return estimateTokens(systemPrompt) + toolTokens;
}

const hasText = message => typeof message.content === "string" ||
  (Array.isArray(message.content) && message.content.some(block => block.type === "text"));

export function findLastUserMessage(messages, userTextRole = "user") {
  return messages.findLast(message => (userTextRole === "any" || message.role === "user") && hasText(message));
}

export function messageText(message) {
  return typeof message?.content === "string"
    ? message.content
    : message?.content?.find?.(block => block.type === "text")?.text ?? "";
}

async function summaryOf(turns, { summarize, logger, limits }) {
  if (!summarize) return null;
  try {
    return await summarize(turns, limits);
  } catch (err) {
    logger.warn(`[agent] context summary failed, the oldest messages are trimmed: ${err.message}`);
    return null;
  }
}

async function compactOldest(messages, count, { prefix, contextWindow, usable, toolResultMax, trimToPct, estimate, scale, emitter, logger, label, summarize, isStopped }) {
  const fill = () => {
    const used = prefix + estimate();
    return { used, max: contextWindow, pct: ctxPct(used, contextWindow) };
  };
  const before = fill();
  const turns = messages.slice(0, count);
  emitter?.send({ type: "context_compacting", ...before });
  const startedAt = Date.now();
  const limits = { maxInputTokens: Math.floor((usable * trimToPct) / 100), maxSummaryTokens: toolResultMax, scale };
  const summary = await summaryOf(turns, { summarize, logger, limits });
  if (isStopped()) {
    emitter?.send({ type: "context_compacted", ok: false, ...before });
    return { droppedMessages: [], summary: null };
  }
  messages.splice(0, count);
  if (summary && messages[0]) attachSummary(messages[0], summary);
  const after = fill();
  logger.info(`[agent] ${label ? `${label} ` : ""}context compacted: ${count} messages ${summary ? "summarized" : "trimmed"}, ${before.pct}% → ${after.pct}% of ${contextWindow} tokens in ${Date.now() - startedAt} ms`);
  emitter?.send({ type: "context_compacted", ok: true, ...after });
  return { droppedMessages: turns, summary };
}

export async function applyTurnBudget(messages, {
  contextWindow, prefixTokens: prefix, emitter, logger, label = "", onShed = null, scale = 1, reasoning = false,
  imageTokens = 0, overBudget = false, summarize = null, isStopped = () => false,
}) {
  if (!(contextWindow > 0)) return { dropped: 0 };
  const settings = turnBudgetSettings();
  const plan = planBudget({ contextWindow, prefixTokens: prefix, ...settings });
  const counting = { scale, reasoning, imageTokens };
  const { trimToPct } = settings;
  const cappedToolResults = capStoredToolResults(messages, plan.toolResultMax, scale)
    + shortenCurrentTurn(messages, { usable: plan.usable, trimToPct, ...counting });
  const fit = fitHistory(messages, { ...plan, ...(overBudget ? { trimAt: 0 } : {}), trimToPct, ...counting });
  const { droppedMessages, summary } = fit.dropped
    ? await compactOldest(messages, fit.dropped, {
        ...plan, prefix, contextWindow, trimToPct, scale, emitter, logger, label, summarize, isStopped,
        estimate: () => estimateTotalTokens(messages, scale, { reasoning, imageTokens }),
      })
    : { droppedMessages: [], summary: null };
  if ((droppedMessages.length || cappedToolResults) && onShed) {
    try {
      await onShed({ dropped: droppedMessages.length, droppedMessages, cappedToolResults, summary });
    } catch (err) {
      logger.warn(`[agent] context shed observer failed: ${err.message}`);
    }
  }
  return { dropped: droppedMessages.length };
}

export async function prepareProviderRequest(messages, { provider, emitter, logger, label, userTextRole = "user", build }) {
  const userText = messageText(findLastUserMessage(messages, userTextRole));
  let built = build(userText, messages);
  const { dropped } = await applyTurnBudget(messages, {
    contextWindow: provider.contextWindow,
    prefixTokens: prefixTokens(built.systemPrompt, estimateTokens(JSON.stringify(built.tools ?? []))),
    imageTokens: imageTokenEstimate(provider.name),
    emitter, logger, label,
  });
  if (dropped) built = build(userText, messages);
  return { messages: [...messages], ...built };
}
