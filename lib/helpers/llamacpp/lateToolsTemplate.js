import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findCachedGguf, readGgufMetadata } from "../ggufModelFacts.js";

export const LATE_TOOLS_KWARG = "aperio_tools";

const PRELUDE = [
  `{%- set aperio = ${LATE_TOOLS_KWARG} if ${LATE_TOOLS_KWARG} is defined else none -%}`,
  "{%- set top_tools = (aperio.base if aperio is not none else (tools if tools is defined else none)) -%}",
  "{%- set late_list = (aperio.late if aperio is not none else []) -%}",
  "",
].join("\n");

const NOTE_INTRO = "New tool available. Call it in the same format as the other tools";

function chatmlNotes() {
  return [
    "{%- set message_index = loop.index0 -%}",
    "{%- for lt in late_list -%}",
    "{%- if lt.at == message_index -%}",
    `{{- '<|im_start|>system\\n${NOTE_INTRO}:\\n<tools>\\n' + (lt.tool | tojson) + '\\n</tools><|im_end|>\\n' -}}`,
    "{%- endif -%}",
    "{%- endfor -%}",
  ].join("\n");
}

const GEMMA_NOTES = [
  "{%- set message_index = loop.index0 + msg_offset -%}",
  "{%- for lt in late_list -%}",
  "{%- if lt.at == message_index -%}",
  `{{- '<|turn>system\\n${NOTE_INTRO}.<|tool>' + (format_function_declaration(lt.tool) | trim) + '<tool|><turn|>\\n' -}}`,
  "{%- endif -%}",
  "{%- endfor -%}",
].join("\n");

const FAMILIES = [
  {
    name: "qwen4",
    edits: [
      ["{%- if tools -%}\n    {{- '\\n\\n' -}}\n    {{- render_tools(tools) -}}\n{%- endif -%}",
        "{%- if top_tools -%}\n    {{- '\\n\\n' -}}\n    {{- render_tools(top_tools) -}}\n{%- endif -%}"],
      ["{%- for message in messages -%}\n    {%- set role = 'system' if message.get('role') == 'developer' else message.get('role') -%}",
        `{%- for message in messages -%}\n${chatmlNotes()}\n    {%- set role = 'system' if message.get('role') == 'developer' else message.get('role') -%}`],
    ],
  },
  {
    name: "qwen35",
    edits: [
      ["{%- if tools and tools is iterable and tools is not mapping %}",
        "{%- if top_tools and top_tools is iterable and top_tools is not mapping %}"],
      ["    {%- for tool in tools %}\n        {{- \"\\n\" }}",
        "    {%- for tool in top_tools %}\n        {{- \"\\n\" }}"],
      ["{%- for message in messages %}\n    {%- set content = render_content(message.content, true)|trim %}",
        `{%- for message in messages %}\n${chatmlNotes()}\n    {%- set content = render_content(message.content, true)|trim %}`],
    ],
  },
  {
    name: "gemma4",
    edits: [
      ["{%- if enable_thinking or tools or (messages and messages[0]['role'] in ['system', 'developer']) -%}",
        "{%- if enable_thinking or top_tools or (messages and messages[0]['role'] in ['system', 'developer']) -%}"],
      ["    {%- if tools -%}\n        {%- for tool in tools %}",
        "    {%- if top_tools -%}\n        {%- for tool in top_tools %}"],
      ["{%- for message in loop_messages -%}\n    {%- if message['role'] != 'tool' -%}",
        `{%- set msg_offset = (messages | length) - (loop_messages | length) -%}\n{%- for message in loop_messages -%}\n${GEMMA_NOTES}\n    {%- if message['role'] != 'tool' -%}`],
    ],
  },
];

function countOf(text, part) {
  return text.split(part).length - 1;
}

export function patchChatTemplate(template) {
  if (typeof template !== "string" || template.includes(LATE_TOOLS_KWARG)) return null;
  const family = FAMILIES.find(f => f.edits.every(([from]) => countOf(template, from) === 1));
  if (!family) return null;
  const body = family.edits.reduce((text, [from, to]) => text.replace(from, () => to), template);
  return { family: family.name, template: PRELUDE + body };
}

export function writeLateToolsTemplate(model, { cacheRoot, dir, findGguf = findCachedGguf, readTemplate = path => readGgufMetadata(path)["tokenizer.chat_template"] } = {}) {
  const gguf = findGguf(model, cacheRoot);
  if (!gguf) return null;
  let patched;
  try { patched = patchChatTemplate(readTemplate(gguf)); } catch { return null; }
  if (!patched) return null;
  const hash = createHash("sha1").update(patched.template).digest("hex").slice(0, 12);
  const path = join(dir, `chat-template-${patched.family}-${hash}.jinja`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, patched.template);
  return { family: patched.family, path };
}
