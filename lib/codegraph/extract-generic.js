// lib/codegraph/extract-generic.js
// Tree-sitter extractor for languages whose AST follows the usual
// "declaration node with a `name` field" shape: Python, Go, Rust, Java,
// Kotlin, C, C++, C#, Ruby, PHP, Swift, Dart, Bash.
//
// Modeled on extract-ts.js but config-driven. Each language only needs a
// LANG_SPEC entry (languages.js) naming the relevant AST node types — the walking,
// owner-attribution, and edge wiring is shared.

import path from 'path';
import { docWindow, leadingBlockDoc, leadingLineDoc } from './doc-comment.js';
import { createOwnerIndex } from './owner-index.js';
import { specFor } from './languages.js';
import { loadParser } from './parser.js';

function getParser(ext) {
  const spec = specFor(ext);
  if (!spec) throw new Error(`No tree-sitter spec for .${ext}`);
  return loadParser(spec.grammar);
}

// ── Shared helpers (mirrors extract-ts.js) ──────────────────────────────────

function leadingDoc(source, node) {
  const before = docWindow(source, node.startIndex);
  return leadingBlockDoc(before)
      ?? leadingLineDoc(before, (l) => l.startsWith('//'), /^\/\/\/?\s?/)
      ?? leadingLineDoc(before, (l) => l.startsWith('#'), /^#\s?/);
}

function firstLine(node) {
  const sig = node.text.split('\n', 1)[0].trim();
  return sig.length > 200 ? sig.slice(0, 197) + '...' : sig;
}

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

function* walk(node) {
  yield node;
  for (let i = 0; i < node.namedChildCount; i++) {
    yield* walk(node.namedChild(i));
  }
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

// ── Main extract ────────────────────────────────────────────────────────────

export async function extract(source, filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const spec = specFor(ext);
  if (!spec) throw new Error(`No tree-sitter spec for .${ext}`);

  let parser, tree;
  try {
    parser = await getParser(ext);
    tree   = parser.parse(source);
    if (!tree?.rootNode) {
      const err = new Error(`tree-sitter returned no tree for ${filePath}`);
      err.code = 'EXTRACT_EMPTY_TREE';
      throw err;
    }
  } catch (err) {
    // A parse that succeeded but produced no usable root still allocated a tree.
    try { tree?.delete(); } catch { /* never allocated, or already freed */ }
    if (ext === "sh" || ext === "bash" || ext === "zsh") {
      return extractBashFallback(source);
    }
    err.message = `extract failed for ${filePath}: ${err.message}`;
    throw err;
  }
  // The tree is WASM-heap resident too — free it the moment traversal is done.
  try { return extractFromTree(tree, source, filePath, spec); }
  finally { tree.delete(); }
}

// Synchronous, and it must stay that way: see the parser-sharing note above.
function extractFromTree(tree, source, filePath, spec) {
  const symbols = [];
  const edges   = [];
  let nextId = 0;
  const newId = () => `s${nextId++}`;

  const pushSymbol = (node, kind, name, qualified) => {
    const localId = newId();
    symbols.push({
      localId, kind, name, qualified,
      start_line: node.startPosition.row + 1,
      end_line:   node.endPosition.row + 1,
      signature:  firstLine(node),
      doc:        leadingDoc(source, node),
      startIdx:   node.startIndex,
      endIdx:     node.endIndex,
    });
    return localId;
  };

  const callTypeMap = new Map(spec.callTypes.map(c => [c.type, c.fnField]));
  const importSet   = new Set(spec.importTypes);

  // Pass 1: symbols.
  const seenClass = new Set();
  for (const node of walk(tree.rootNode)) {
    if (spec.classTypes.includes(node.type)) {
      const name = nameOf(node);
      if (!name) continue;
      const qualified = `${filePath}::${name}`;
      // Rust impl_item shares a name with the struct/enum/trait it extends —
      // keep the impl as an owner for method climbing without re-emitting.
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

  // Pass 2: edges. The owner index is built once here, after pass 1 has
  // populated the symbol table — see lib/codegraph/owner-index.js.
  const ownerAt = createOwnerIndex(symbols);
  for (const node of walk(tree.rootNode)) {
    if (importSet.has(node.type)) {
      const mod = firstLine(node);
      edges.push({
        srcLocalId: '__file__',
        dst_unresolved: mod,
        kind: 'imports',
        src_line: node.startPosition.row + 1,
      });
      continue;
    }
    const fnField = callTypeMap.get(node.type);
    if (fnField === undefined) continue;
    const callee = calleeName(node.childForFieldName(fnField));
    if (!callee) continue;
    const owner = ownerAt(node.startIndex);
    if (!owner) continue;
    edges.push({
      srcLocalId: owner,
      dst_unresolved: callee,
      kind: 'calls',
      src_line: node.startPosition.row + 1,
    });
  }

  return { symbols, edges };
}
