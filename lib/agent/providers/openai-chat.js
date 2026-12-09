import logger from "../../helpers/logger.js";

const MIB = 1024 * 1024;
const imageUrl = (b) => ({ type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
const textOf = (blocks) => blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
const b64Mib = (length) => Math.round(length * 3 / 4 / MIB);

export async function postChatStream({ url, headers = {}, body, setAbort, timeoutMs }) {
  const controller = new AbortController();
  setAbort(controller);
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => timeoutController.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.any([controller.signal, timeoutController.signal]),
    });
    clearTimeout(timeoutId);
    return response;
  } catch (e) {
    clearTimeout(timeoutId);
    if (timeoutController.signal.aborted) e.isTimeout = true;
    throw e;
  }
}

function toolResultMessages(results, vision, rules) {
  const out = [];
  for (const tr of results) {
    const text = Array.isArray(tr.content) ? textOf(tr.content) : (typeof tr.content === "string" ? tr.content : "");
    const images = Array.isArray(tr.content) ? tr.content.filter((b) => b.type === "image") : [];
    if (rules.toolImages === "describe") {
      out.push({ role: "tool", tool_call_id: tr.tool_use_id, content: text || (images.length ? "[image processed]" : "No result") });
      continue;
    }
    const shown = vision === false ? [] : images;
    out.push({ role: "tool", tool_call_id: tr.tool_use_id, content: text || (shown.length ? "[image attached]" : "No result") });
    if (shown.length) out.push({ role: "user", content: shown.map(imageUrl) });
  }
  return out;
}

function fitsImageCap(block, rules) {
  if (!block.source?.data) return false;
  if (block.source.data.length <= rules.maxImageB64) return true;
  logger.warn(`[${rules.label}] skipping oversized image (~${b64Mib(block.source.data.length)} MiB > ${b64Mib(rules.maxImageB64)} MiB)`);
  return false;
}

function messageImages(m, vision, rules) {
  if (vision === false || (rules.userImagesOnly && m.role !== "user")) return [];
  return m.content
    .filter((b) => b.type === "image" && (!rules.maxImageB64 || fitsImageCap(b, rules)))
    .map(imageUrl);
}

function reasoningOf(m, toolCalls, rules) {
  if (m.reasoning_content) return { reasoning_content: m.reasoning_content };
  return rules.reasoningOnToolCalls && toolCalls.length ? { reasoning_content: "" } : {};
}

export function toOpenAIMessages(messages, systemPrompt, vision, rules = {}) {
  return [{ role: "system", content: systemPrompt }, ...messages.flatMap((m) => {
    if (Array.isArray(m.content) && m.content[0]?.type === "tool_result") return toolResultMessages(m.content, vision, rules);
    if (Array.isArray(m.content)) {
      const text = textOf(m.content);
      const images = messageImages(m, vision, rules);
      const toolCalls = m.content
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input) } }));
      const content = images.length > 0 ? [{ type: "text", text: text || "" }, ...images] : (text || "");
      return [{ role: m.role, content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}), ...reasoningOf(m, toolCalls, rules) }];
    }
    return [{ role: m.role, content: m.content ?? "", ...(m.reasoning_content ? { reasoning_content: m.reasoning_content } : {}) }];
  })];
}
