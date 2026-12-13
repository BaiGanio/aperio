import { configNumber } from "../config.js";
import { estimateTokens } from "../memory/tokenCount.js";
import { zodToJsonSchema } from "../providers/schema.js";
import { capStoredToolResults, estimateTotalTokens, fitHistory, planBudget } from "../context/trim.js";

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

export async function applyTurnBudget(messages, { contextWindow, prefixTokens: prefix, emitter, logger, label = "", onShed = null, scale = 1, reasoning = false }) {
  if (!(contextWindow > 0)) return { dropped: 0, pct: 0 };
  const settings = turnBudgetSettings();
  const { usable, toolResultMax } = planBudget({ contextWindow, prefixTokens: prefix, ...settings });
  const cappedToolResults = capStoredToolResults(messages, toolResultMax, scale);
  const fit = fitHistory(messages, { usable, ...settings, scale, reasoning });
  const droppedMessages = fit.dropped ? messages.splice(0, fit.dropped) : [];
  if (droppedMessages.length) {
    logger.info(`[agent] ${label ? `${label} ` : ""}context trimmed: dropped ${droppedMessages.length} messages at ${fit.pct}% of ${usable} usable tokens`);
    emitter?.send({ type: "context_trimmed", dropped: droppedMessages.length, pct: fit.pct });
  }
  if ((droppedMessages.length || cappedToolResults) && onShed) {
    try {
      await onShed({ dropped: droppedMessages.length, droppedMessages, cappedToolResults, pct: fit.pct });
    } catch (err) {
      logger.warn(`[agent] context shed observer failed: ${err.message}`);
    }
  }
  return { dropped: droppedMessages.length, pct: fit.pct };
}

export async function prepareProviderRequest(messages, { provider, emitter, logger, signals, observedInputTokens, label, userTextRole = "user", build }) {
  const hwm = observedInputTokens > 0 ? observedInputTokens : estimateTotalTokens(messages);
  signals.emit(emitter, hwm, provider.contextWindow);
  const userText = messageText(findLastUserMessage(messages, userTextRole));
  let built = build(userText, messages);
  const { dropped } = await applyTurnBudget(messages, {
    contextWindow: provider.contextWindow,
    prefixTokens: prefixTokens(built.systemPrompt, estimateTokens(JSON.stringify(built.tools ?? []))),
    emitter, logger, label,
  });
  if (dropped) built = build(userText, messages);
  return { messages: [...messages], ...built };
}
