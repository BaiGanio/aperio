// T3.3 - markdown text -> block tree, no DOM (spec S3.3 §2.1).
// Ported from v1 (archive/v1-final): tests/unit/public/markdown-fences.test.js (the
// fence-pairing cases; the 4 Mermaid cases are cut, Mermaid is later), and
// markdown-link-escape / markdown-image-escape (as tree values: v2 sets attributes
// through the DOM, never builds HTML, so "escaping" becomes "the URL is kept exactly
// and only http(s) is a link"). v2 renders no images: ![a](u) stays text.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';

let parseBlocks;
let parseInline;
before(async () => ({ parseBlocks, parseInline } = await importPublic('lib/markdown-parse.js')));

const F = '```';
const codes = (blocks) => blocks.filter((b) => b.type === 'code');
/** Plain text of an inline tree. */
const text = (nodes) => nodes.map((n) => (n.children ? text(n.children) : n.type === 'break' ? '\n' : n.text)).join('');

// --- fences (v1 markdown-fences.test.js) ---

test('v1: a markdown block keeps a nested fenced block as its content', () => {
  const src = [F + 'markdown', '# Email Notification Service', '', '## Route', F + 'mermaid', 'flowchart LR', 'A --> B', F, '', '## Frontier', F].join('\n');
  const blocks = parseBlocks(src);
  assert.equal(blocks.length, 1, 'one block, not markdown + loose prose + a stray block');
  assert.equal(blocks[0].type, 'code');
  assert.equal(blocks[0].lang, 'markdown');
  assert.match(blocks[0].text, /flowchart LR/);
  assert.match(blocks[0].text, /## Frontier$/);
  assert.equal(blocks[0].closed, true);
});

test('v1: an info-string line never closes a block', () => {
  const blocks = parseBlocks([F + 'js', 'const a = 1;', F + 'python', 'b = 2', F].join('\n'));
  assert.equal(codes(blocks).length, 1);
  assert.equal(blocks[0].lang, 'js');
  assert.match(blocks[0].text, /b = 2/);
});

test('v1: a wider outer fence contains narrower inner fences', () => {
  const blocks = parseBlocks([F + '`text', F + 'js', 'x', F, F + '`', 'after'].join('\n'));
  assert.equal(codes(blocks).length, 1);
  assert.equal(blocks[0].lang, 'text');
  assert.equal(blocks.at(-1).type, 'paragraph');
  assert.equal(text(blocks.at(-1).inline), 'after');
});

test('v1: a fence the model never closed still becomes one code block', () => {
  const blocks = parseBlocks([F + 'js', 'const a = 1;', 'const b = 2;'].join('\n'));
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].closed, false);
  assert.equal(blocks[0].text, 'const a = 1;\nconst b = 2;');
});

test('v1: two sibling blocks are still two blocks', () => {
  const blocks = parseBlocks([F + 'js', 'a', F, 'prose', F + 'sh', 'b', F].join('\n'));
  assert.deepEqual(codes(blocks).map((b) => b.lang), ['js', 'sh']);
});

test('v1 (cut): markdown inside markdown is shown as code, never rendered, so it cannot recurse', () => {
  const inner = [F + 'markdown', '# Deep', F].join('\n');
  const blocks = parseBlocks([F + 'markdown', F + 'markdown', inner, F, F].join('\n'));
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'code');
  assert.ok(!blocks.some((b) => b.type === 'heading'));
});

// --- links and images (v1 markdown-link-escape / markdown-image-escape) ---

test('v1: a quote in a link URL is kept as part of the URL, never a new attribute', () => {
  const [link] = parseInline('[click](https://example.com/"onmouseover="alert(1))');
  assert.equal(link.type, 'link');
  assert.equal(link.href, 'https://example.com/"onmouseover="alert(1)');
});

test('v1: a query string is kept exactly once', () => {
  const [link] = parseInline('[search](https://example.com/?a=1&b=2)');
  assert.equal(link.href, 'https://example.com/?a=1&b=2');
  assert.equal(text(link.children), 'search');
});

test('only http and https become links; javascript:, data:, relative stay text', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', '/scratch/x', 'vbscript:x']) {
    const nodes = parseInline('[x](' + url + ')');
    assert.ok(!nodes.some((n) => n.type === 'link'), url + ' became a link');
    assert.equal(text(nodes), '[x](' + url + ')');
  }
});

test('v1 (cut): images are not rendered; ![alt](url) stays text, any scheme', () => {
  for (const src of ['![pic](https://example.com/a.png?w=1&h=2)', '![pic](javascript:alert(1))', '![Bob\'s "great" pic](https://e.com/i.png)']) {
    const nodes = parseInline(src);
    assert.ok(!nodes.some((n) => n.type === 'link' || n.type === 'image'), src);
    assert.equal(text(nodes), src);
  }
});

// --- HTML is never parsed ---

test('raw HTML stays text: <script>, <img onerror>, entities', () => {
  const src = '<script>alert(1)</script> <img src=x onerror=alert(2)> &lt;b&gt;';
  const blocks = parseBlocks(src);
  assert.equal(blocks.length, 1);
  assert.equal(text(blocks[0].inline), src);
});

// --- the subset ---

test('headings 1-3; #### and deeper render as level 3; "#x" is not a heading', () => {
  const blocks = parseBlocks('# A\n## B\n### C\n#### D\n#x');
  assert.deepEqual(blocks.slice(0, 4).map((b) => [b.type, b.level, text(b.inline)]), [['heading', 1, 'A'], ['heading', 2, 'B'], ['heading', 3, 'C'], ['heading', 3, 'D']]);
  assert.equal(blocks[4].type, 'paragraph');
});

test('inline: bold, italic, code, and code keeps its stars', () => {
  const nodes = parseInline('a **b** _c_ *d* `**e**` snake_case_word');
  assert.deepEqual(nodes.map((n) => n.type), ['text', 'strong', 'text', 'em', 'text', 'em', 'text', 'code', 'text']);
  assert.equal(nodes[7].text, '**e**');
  assert.equal(text(nodes.slice(-1)), ' snake_case_word');
});

test('a backslash escapes a marker', () => {
  assert.equal(text(parseInline('\\*not em\\*')), '*not em*');
});

test('lists: unordered, ordered with start, two levels', () => {
  const [ul, ol] = parseBlocks('- a\n- b\n  - b1\n\n3. x\n4. y');
  assert.equal(ul.type, 'list');
  assert.equal(ul.ordered, false);
  assert.deepEqual(ul.items.map((i) => text(i.inline)), ['a', 'b']);
  assert.equal(ul.items[1].children[0].type, 'list');
  assert.deepEqual(ul.items[1].children[0].items.map((i) => text(i.inline)), ['b1']);
  assert.equal(ol.ordered, true);
  assert.equal(ol.start, 3);
});

test('table with header, alignment and rows; a pipe in code does not split a cell', () => {
  const [t] = parseBlocks('| Step | Time |\n|:---|---:|\n| a | `x|y` |\n| b | 2 s |');
  assert.equal(t.type, 'table');
  assert.deepEqual(t.header.map(text), ['Step', 'Time']);
  assert.deepEqual(t.align, ['left', 'right']);
  assert.deepEqual(t.rows.map((r) => r.map(text)), [['a', 'x|y'], ['b', '2 s']]);
});

test('blockquote, rule, and a paragraph keeps its line breaks', () => {
  const blocks = parseBlocks('> quoted **note**\n\n---\n\nline one\nline two');
  assert.equal(blocks[0].type, 'quote');
  assert.equal(blocks[0].blocks[0].type, 'paragraph');
  assert.equal(blocks[1].type, 'rule');
  assert.equal(text(blocks[2].inline), 'line one\nline two');
});

test('every block knows where it ends in the source', () => {
  const src = '# A\n\npara\n\n- x\n';
  const blocks = parseBlocks(src);
  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks.map((b) => src.slice(0, b.end)), ['# A\n\n', '# A\n\npara\n\n', src]);
});

test('deep nesting is bounded: 1000 ">" and 1000 "*" do not blow the stack', () => {
  assert.doesNotThrow(() => parseBlocks('>'.repeat(1000) + ' x'));
  assert.doesNotThrow(() => parseInline('*'.repeat(1000) + 'x' + '*'.repeat(1000)));
});
