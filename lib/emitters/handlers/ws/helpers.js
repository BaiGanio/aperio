import { isLocalProvider } from "../../../providers/index.js";
import { dropPlaceholders } from "../../../privacy/redact.js";

// Collapse any provider-specific content blocks (Anthropic tool_use/tool_result,
// image blocks, etc.) to plain text in-place. Called before a cross-provider
// model switch so the history survives the format change without losing context.
export function normalizeMessages(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!Array.isArray(m.content)) continue; // already a string — leave it

    // Check if the message contains image blocks — if so, preserve the whole
    // array as-is so the next provider receives image context.
    const hasImage = m.content.some(b => b.type === "image");
    if (hasImage) {
      // Strip tool blocks but preserve text + image blocks.
      m.content = m.content.filter(b => b.type === "text" || b.type === "image");
      // If nothing remains after filtering, drop the message.
      if (m.content.length === 0) {
        msgs.splice(i, 1);
      }
      continue;
    }

    const text = m.content
      .filter(b => b.type === "text")
      .map(b => b.text)
      .join("\n")
      .trim();
    if (text) {
      msgs[i] = { role: m.role, content: text };
    } else {
      // Message was purely tool_use / tool_result with no text — drop it so
      // the new provider doesn't see an empty or structurally invalid entry.
      msgs.splice(i, 1);
    }
  }
}

export function needsHistoryChoice(messages, fromProvider, toProvider) {
  return isLocalProvider(fromProvider) && !isLocalProvider(toProvider) && messages.some((message) => message.role === "assistant");
}

const SUMMARIZE_RE = /\b(summarize|summarise|summarization|summary|recap)\b.*\b(our|this|the)?\s*(conversation|chat|discussion|session|history|we('ve| have) (discussed|talked|covered))\b|\bsummarize\s+(it|this|everything|all)\b|\b(tl;?dr|tldr)\b/i;

export function isSummarizeIntent(text) {
  return SUMMARIZE_RE.test(text?.trim() ?? "");
}

export function buildHistoryText(msgs) {
  return msgs
    .filter(m =>
      m.role !== "tool" &&
      !(Array.isArray(m.content) && m.content[0]?.type === "tool_result")
    )
    .map(m => {
      const role = m.role === "user" ? "User" : "Assistant";
      const text = Array.isArray(m.content)
        ? m.content.filter(b => b.type === "text").map(b => b.text).join(" ").trim()
        : String(m.content || "").trim();
      return text ? `${role}: ${text}` : null;
    })
    .filter(Boolean)
    .join("\n\n");
}

export function tagLastAssistant(msgs, p) {
  const last = msgs[msgs.length - 1];
  if (last?.role === "assistant") {
    last._model    = p.model;
    last._provider = p.name;
  }
}

export function buildSummaryPrompt(history) {
  return `Summarize the following conversation in at most 8 concise bullet points, so the work can go on without the full text. Start with the user's goal. Then keep the decisions, the exact facts (names, numbers, settings), the open questions, and the files with their paths. Skip pleasantries.\n\nConversation:\n${history}`;
}

export async function rememberSummary(callTool, summary) {
  const title = `Conversation — ${new Date().toLocaleDateString("en-GB", {
    day: "2-digit", month: "short", year: "numeric",
  })}`;
  let failed = false;
  const answer = await callTool("remember", {
    type: "project", title, content: dropPlaceholders(summary),
    tags: ["conversation-summary"], importance: 3,
  }, undefined, { onRawResult: (result) => { failed = Boolean(result?.isError); } });
  if (failed || String(answer).startsWith("❌")) throw new Error(answer);
}

export function buildHandoffPrompt(focus, history) {
  const focusLine = (focus && typeof focus === "string" && focus.trim())
    ? focus.trim()
    : "Continue the current task from where this session left off.";
  const prompt = [
    "Produce a handoff document for a fresh agent to continue this work.",
    `Next session focus: ${focusLine}`,
    "",
    "Follow exactly this structure (omit empty sections, do not pad):",
    "",
    "# Handoff — <one-line title>",
    "**Created:** <ISO timestamp>",
    "**Next session focus:** <one sentence>",
    "",
    "## Active task",
    "## State of play",
    "## Key decisions made this session",
    "## Open questions",
    "## Artifacts",
    "## Suggested skills for the next agent",
    "## Gotchas",
    "",
    "Rules: link by absolute path/URL, do not duplicate artifacts. Redact secrets.",
    "Be terse. No narration. No recap after the document.",
    "",
    "Conversation transcript:",
    history,
  ].join("\n");
  return { focusLine, prompt };
}
