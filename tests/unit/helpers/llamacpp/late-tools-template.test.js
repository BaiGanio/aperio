import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { patchChatTemplate, writeLateToolsTemplate, LATE_TOOLS_KWARG } from "../../../../lib/helpers/llamacpp/lateToolsTemplate.js";

const fixture = name => readFileSync(new URL(`../../../fixtures/chat-templates/${name}.jinja`, import.meta.url), "utf8");

describe("patchChatTemplate", () => {
  for (const [file, family] of [["qwen4", "qwen4"], ["qwen35-ornith", "qwen35"], ["gemma4-e4b", "gemma4"]]) {
    test(`patches the ${file} template as ${family}`, () => {
      const patched = patchChatTemplate(fixture(file));
      assert.equal(patched.family, family);
      assert.ok(patched.template.startsWith(`{%- set aperio = ${LATE_TOOLS_KWARG} if ${LATE_TOOLS_KWARG} is defined else none -%}`));
      assert.ok(patched.template.includes("top_tools"));
      assert.ok(patched.template.includes("for lt in late_list"));
      assert.ok(patched.template.includes("lt.at == message_index"));
    });

    test(`${file}: the top tools block reads top_tools, not tools`, () => {
      const patched = patchChatTemplate(fixture(file)).template;
      const original = fixture(file);
      assert.ok(original.includes("for tool in tools") || original.includes("render_tools(tools)"));
      assert.ok(!patched.includes("{{- render_tools(tools) -}}"));
      assert.ok(!/for tool in tools %\}\n\s+\{\{- ("\\n"|'<\|tool>')/.test(patched));
    });
  }

  test("is deterministic", () => {
    assert.equal(patchChatTemplate(fixture("qwen4")).template, patchChatTemplate(fixture("qwen4")).template);
  });

  test("returns null for an unknown template", () => {
    assert.equal(patchChatTemplate("{% for message in messages %}{{ message.content }}{% endfor %}"), null);
  });

  test("returns null when a patch point appears twice", () => {
    const anchor = "{%- if tools and tools is iterable and tools is not mapping %}";
    assert.equal(patchChatTemplate(fixture("qwen35-ornith").replace(anchor, anchor + anchor)), null);
  });

  test("returns null for an already patched template", () => {
    assert.equal(patchChatTemplate(patchChatTemplate(fixture("gemma4-e4b")).template), null);
  });

  test("returns null for a non-string", () => {
    assert.equal(patchChatTemplate(undefined), null);
  });
});

describe("writeLateToolsTemplate", () => {
  test("writes the patched template for a cached model", t => {
    const dir = mkdtempSync(join(tmpdir(), "late-tools-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const gguf = join(dir, "model.gguf");
    const result = writeLateToolsTemplate(gguf, { dir, readTemplate: () => fixture("qwen4"), findGguf: () => gguf });
    assert.equal(result.family, "qwen4");
    assert.ok(existsSync(result.path));
    assert.equal(readFileSync(result.path, "utf8"), patchChatTemplate(fixture("qwen4")).template);
  });

  test("returns null when the model is not cached", () => {
    assert.equal(writeLateToolsTemplate("nobody/none:Q4", { dir: tmpdir(), findGguf: () => null }), null);
  });

  test("returns null when the template cannot be read or patched", () => {
    assert.equal(writeLateToolsTemplate("x", { dir: tmpdir(), findGguf: () => "/x.gguf", readTemplate: () => { throw new Error("bad"); } }), null);
    assert.equal(writeLateToolsTemplate("x", { dir: tmpdir(), findGguf: () => "/x.gguf", readTemplate: () => "{{ x }}" }), null);
  });
});
