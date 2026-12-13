export function firstLine(node) {
  const sig = node.text.split('\n', 1)[0].trim();
  return sig.length > 200 ? sig.slice(0, 197) + '...' : sig;
}

export function* walk(node) {
  yield node;
  for (let i = 0; i < node.namedChildCount; i++) {
    yield* walk(node.namedChild(i));
  }
}

function freeTree(tree) {
  try {
    tree?.delete();
  } catch {
    return false;
  }
  return true;
}

export async function extractWithTree({ source, filePath, getParser, extractFromTree, recover = () => null }) {
  let tree;
  try {
    const parser = await getParser();
    tree = parser.parse(source);
    if (!tree?.rootNode) {
      const err = new Error(`tree-sitter returned no tree for ${filePath}`);
      err.code = 'EXTRACT_EMPTY_TREE';
      throw err;
    }
  } catch (err) {
    freeTree(tree);
    const recovered = recover();
    if (recovered) return recovered;
    err.message = `extract failed for ${filePath}: ${err.message}`;
    throw err;
  }
  try { return extractFromTree(tree); }
  finally { tree.delete(); }
}

export function symbolTable(source, docOf) {
  const symbols = [];
  let nextId = 0;
  const pushSymbol = (node, kind, name, qualified) => {
    const localId = `s${nextId++}`;
    symbols.push({
      localId, kind, name, qualified,
      start_line: node.startPosition.row + 1,
      end_line:   node.endPosition.row + 1,
      signature:  firstLine(node),
      doc:        docOf(source, node),
      startIdx:   node.startIndex,
      endIdx:     node.endIndex,
    });
    return localId;
  };
  return { symbols, pushSymbol };
}

export function importEdge(node, mod) {
  return { srcLocalId: '__file__', dst_unresolved: mod, kind: 'imports', src_line: node.startPosition.row + 1 };
}

export function callEdge(ownerAt, node, callee) {
  const owner = ownerAt(node.startIndex);
  return owner ? { srcLocalId: owner, dst_unresolved: callee, kind: 'calls', src_line: node.startPosition.row + 1 } : null;
}
