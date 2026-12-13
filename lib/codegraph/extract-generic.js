// lib/codegraph/extract-generic.js
// Tree-sitter extractor for languages whose AST follows the usual
// "declaration node with a `name` field" shape: Python, Go, Rust, Java,
// Kotlin, C, C++, C#, Ruby, PHP, Swift, Dart, Bash.
//
// Modeled on extract-ts.js but config-driven. Each language only needs a
// LANG_SPEC entry (languages.js) naming the relevant AST node types — the walking,
// owner-attribution, and edge wiring is shared.

import path from 'path';
import { leadingDoc } from './doc-comment.js';
import { callEdge, extractWithTree, firstLine, importEdge, symbolTable, walk } from './extract-shared.js';
import { createOwnerIndex } from './owner-index.js';
import { specFor } from './languages.js';
import { loadParser } from './parser.js';

function getParser(ext) {
  const spec = specFor(ext);
  if (!spec) throw new Error(`No tree-sitter spec for .${ext}`);
  return loadParser(spec.grammar);
}

const LINE_DOCS = [['//', /^\/\/\/?\s?/], ['#', /^#\s?/]];
const docOf = (source, node) => leadingDoc(source, node, LINE_DOCS);

function nameOf(node) {
  // Prefer the `name` field where the grammar exposes it.
  const named = node.childForFieldName('name');
  if (named) return named.text;
  // C-family wraps the identifier inside a (possibly nested) declarator.
  const decl = node.childForFieldName('declarator');
  if (decl) {
    const inner = nameOf(decl);
    if (inner) return inner;
  }
  // Grammars like Kotlin expose `simple_identifier` / `type_identifier`
  // as the first identifier-typed named child.
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c.type === 'identifier' || c.type.endsWith('_identifier')) return c.text;
  }
  return null;
}

function enclosingClass(node, classTypes) {
  let p = node.parent;
  while (p) {
    if (classTypes.includes(p.type)) return p;
    p = p.parent;
  }
  return null;
}

// Best-effort extraction of a callee's leaf name (`foo`, or last segment of
// `a.b.foo` / `a::b::foo`). Returns null when not a plain identifier.
function calleeName(fn) {
  if (!fn) return null;
  // Common member-access shapes across grammars.
  const member = ['member_expression', 'field_expression', 'scoped_identifier', 'navigation_expression'];
  if (member.includes(fn.type)) {
    const last = fn.childForFieldName('property')
              ?? fn.childForFieldName('field')
              ?? fn.childForFieldName('name')
              ?? fn.namedChild(fn.namedChildCount - 1);
    if (last) return last.text;
  }
  const txt = fn.text;
  if (/^[A-Za-z_$][\w$]*$/.test(txt)) return txt;
  return null;
}

// The Bash grammar bundled by tree-sitter-wasms can throw from its external
// scanner for otherwise valid scripts (notably larger scripts using nested
// case/compound commands). Code graph indexing is best-effort, so retain the
// useful declaration symbols instead of dropping the whole file and logging a
// noisy startup error. This intentionally extracts only function declarations;
// shell commands do not produce useful call/import edges for the graph.
function extractBashFallback(source) {
  const symbols = [];
  const re = /^(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(\s*\))?\s*\{/gm;
  let match;
  while ((match = re.exec(source)) !== null) {
    const line = source.slice(0, match.index).split("\n").length;
    symbols.push({
      localId: `s${symbols.length}`,
      kind: "function",
      name: match[1],
      qualified: match[1],
      start_line: line,
      end_line: line,
      signature: match[0].trim(),
      doc: null,
    });
  }
  return { symbols, edges: [] };
}

export async function extract(source, filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const spec = specFor(ext);
  if (!spec) throw new Error(`No tree-sitter spec for .${ext}`);
  return extractWithTree({
    source,
    filePath,
    getParser: () => getParser(ext),
    extractFromTree: (tree) => extractFromTree(tree, source, filePath, spec),
    recover: () => (ext === "sh" || ext === "bash" || ext === "zsh" ? extractBashFallback(source) : null),
  });
}

function extractFromTree(tree, source, filePath, spec) {
  const { symbols, pushSymbol } = symbolTable(source, docOf);
  const edges = [];
  const callTypeMap = new Map(spec.callTypes.map(c => [c.type, c.fnField]));
  const importSet   = new Set(spec.importTypes);

  const seenClass = new Set();
  for (const node of walk(tree.rootNode)) {
    if (spec.classTypes.includes(node.type)) {
      const name = nameOf(node);
      if (!name) continue;
      const qualified = `${filePath}::${name}`;
      if (seenClass.has(qualified)) continue;
      seenClass.add(qualified);
      pushSymbol(node, 'class', name, qualified);
      continue;
    }
    const isMethod = spec.methodTypes.includes(node.type);
    const isFn     = spec.fnTypes.includes(node.type);
    if (!isMethod && !isFn) continue;

    const name = nameOf(node);
    if (!name) continue;

    const parentClass = enclosingClass(node, spec.classTypes);
    if (isMethod || parentClass) {
      const className = parentClass ? nameOf(parentClass) : null;
      const qualified = className
        ? `${filePath}::${className}${spec.sep}${name}`
        : `${filePath}::${name}`;
      pushSymbol(node, 'method', name, qualified);
    } else {
      pushSymbol(node, 'function', name, `${filePath}::${name}`);
    }
  }

  const ownerAt = createOwnerIndex(symbols);
  for (const node of walk(tree.rootNode)) {
    if (importSet.has(node.type)) {
      edges.push(importEdge(node, firstLine(node)));
      continue;
    }
    const fnField = callTypeMap.get(node.type);
    if (fnField === undefined) continue;
    const callee = calleeName(node.childForFieldName(fnField));
    if (!callee) continue;
    const edge = callEdge(ownerAt, node, callee);
    if (edge) edges.push(edge);
  }

  return { symbols, edges };
}
