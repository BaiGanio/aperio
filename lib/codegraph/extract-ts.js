// lib/codegraph/extract-ts.js
// Tree-sitter based extractor for JS / JSX / TS / TSX. Replaces the regex
// extractor — handles nested classes, TS generics, decorators, template
// strings, object-literal methods, and async arrows correctly.
//
// Grammars come from `tree-sitter-wasms` (prebuilt, no native toolchain).

import path from 'path';
import { leadingDoc } from './doc-comment.js';
import { callEdge, extractWithTree, importEdge, symbolTable, walk } from './extract-shared.js';
import { createOwnerIndex } from './owner-index.js';
import { JS_GRAMMARS } from './languages.js';
import { loadParser } from './parser.js';

function getParser(ext) {
  const grammar = JS_GRAMMARS[ext];
  if (!grammar) throw new Error(`No tree-sitter grammar for .${ext}`);
  return loadParser(grammar);
}

const SYMBOL_TYPES = new Set([
  'function_declaration', 'generator_function_declaration',
  'class_declaration', 'method_definition',
  'lexical_declaration',  // const foo = () => ...
  'function_expression', 'arrow_function',  // when assigned to variable
]);

const LINE_DOCS = [['//', /^\/\/\s?/]];
const docOf = (source, node) => leadingDoc(source, node, LINE_DOCS);

function nameOf(node) {
  // Most declarations expose `name` as a field.
  const n = node.childForFieldName('name');
  if (n) return n.text;
  // arrow_function / function_expression have no name themselves —
  // resolved at the assignment site (lexical_declaration handler).
  return null;
}

export async function extract(source, filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return extractWithTree({
    source,
    filePath,
    getParser: () => getParser(ext),
    extractFromTree: (tree) => extractFromTree(tree, source, filePath),
  });
}

function extractFromTree(tree, source, filePath) {
  const { symbols, pushSymbol } = symbolTable(source, docOf);
  const edges = [];

  for (const node of walk(tree.rootNode)) {
    switch (node.type) {
      case 'function_declaration':
      case 'generator_function_declaration': {
        const name = nameOf(node);
        if (name) pushSymbol(node, 'function', name, `${filePath}::${name}`);
        break;
      }
      case 'class_declaration': {
        const name = nameOf(node);
        if (!name) break;
        const localId = pushSymbol(node, 'class', name, `${filePath}::${name}`);
        const heritage = node.childForFieldName('heritage') ||
                         node.descendantsOfType?.('class_heritage')?.[0];
        if (heritage) {
          const parentName = heritage.namedChild(0)?.text;
          if (parentName) {
            edges.push({
              srcLocalId: localId,
              dst_unresolved: parentName.replace(/^extends\s+/, '').trim(),
              kind: 'extends',
              src_line: node.startPosition.row + 1,
            });
          }
        }
        break;
      }
      case 'method_definition': {
        const name = nameOf(node);
        if (!name) break;
        let p = node.parent;
        while (p && p.type !== 'class_declaration' && p.type !== 'class') p = p.parent;
        const className = p ? nameOf(p) : null;
        const qualified = className
          ? `${filePath}::${className}.${name}`
          : `${filePath}::${name}`;
        pushSymbol(node, 'method', name, qualified);
        break;
      }
      case 'lexical_declaration':
      case 'variable_declaration': {
        for (let i = 0; i < node.namedChildCount; i++) {
          const decl = node.namedChild(i);
          if (decl.type !== 'variable_declarator') continue;
          const name = decl.childForFieldName('name')?.text;
          const init = decl.childForFieldName('value');
          if (!name || !init) continue;
          if (init.type === 'arrow_function' || init.type === 'function_expression') {
            pushSymbol(decl, 'const', name, `${filePath}::${name}`);
          }
        }
        break;
      }
    }
  }

  const ownerAt = createOwnerIndex(symbols);
  for (const node of walk(tree.rootNode)) {
    if (node.type === 'import_statement') {
      const src = node.childForFieldName('source');
      if (src) edges.push(importEdge(node, src.text.replace(/^['"`]|['"`]$/g, '')));
    } else if (node.type === 'call_expression') {
      const fn = node.childForFieldName('function');
      if (!fn) continue;
      const callee = fn.type === 'member_expression'
        ? fn.childForFieldName('property')?.text
        : fn.text;
      if (!callee || !/^[A-Za-z_$][\w$]*$/.test(callee)) continue;
      const edge = callEdge(ownerAt, node, callee);
      if (edge) edges.push(edge);
    }
  }

  return { symbols, edges };
}
