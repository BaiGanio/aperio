import { countUserTurns } from "../tool-profiles.js";
import { LATE_TOOLS_KWARG } from "../../helpers/llamacpp/lateToolsTemplate.js";

const offeredByMessages = new WeakMap();

function isUserText(message) {
  return Boolean(message) && countUserTurns([message]) === 1;
}

export function recordOfferedTools(messages, names) {
  const offered = offeredByMessages.get(messages) ?? new Map();
  const message = messages.findLast(isUserText) ?? null;
  const next = !isUserText(messages.at(-1));
  for (const name of names) if (!offered.has(name)) offered.set(name, { message, next });
  offeredByMessages.set(messages, offered);
  return offered;
}

function toolResultTexts(messages) {
  return messages.flatMap(message => Array.isArray(message?.content)
    ? message.content.filter(block => block?.type === "tool_result").map(block => typeof block.content === "string"
      ? block.content
      : (Array.isArray(block.content) ? block.content.map(part => part?.text ?? "").join("\n") : ""))
    : []);
}

function describedByToolResult(texts, name) {
  return texts.some(text => text.includes(`- ${name}: `) && text.includes("\n  parameters: "));
}

function turnsAfterAnchor(userTurns, anchor) {
  const index = userTurns.lastIndexOf(anchor.message);
  if (index < 0) return Infinity;
  return userTurns.length - 1 - index - (anchor.next ? 1 : 0);
}

export function buildToolLayout({ messages, openaiMessages, offered = new Map(), baseNames, declOf }) {
  const baseSet = new Set(baseNames);
  const base = baseNames.map(declOf).filter(Boolean);
  const userTurns = messages.filter(isUserText);
  const userIndexes = openaiMessages.flatMap((message, index) => message.role === "user" ? [index] : []);
  const resultTexts = toolResultTexts(messages);
  const late = [];
  for (const [name, anchor] of offered) {
    if (anchor.next && describedByToolResult(resultTexts, name)) continue;
    const after = turnsAfterAnchor(userTurns, anchor);
    const tool = baseSet.has(name) || after < 0 ? null : declOf(name);
    if (!tool || !userIndexes.length) continue;
    late.push({ at: userIndexes[Math.max(0, userIndexes.length - 1 - after)], tool });
  }
  return { base, late };
}

export function toolLayoutKwargs(layout) {
  return layout ? { [LATE_TOOLS_KWARG]: layout } : {};
}
