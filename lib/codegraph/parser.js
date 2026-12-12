import TreeSitter from 'web-tree-sitter';
import { createRequire } from 'module';
import path from 'path';

const require = createRequire(import.meta.url);
const Parser = TreeSitter.default ?? TreeSitter;

let parserReady = null;
const languages = new Map();
const parsers = new Map();

export async function loadParser(grammar) {
  if (!parserReady) parserReady = Parser.init();
  await parserReady;

  if (!languages.has(grammar)) {
    const grammarDir = path.join(path.dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');
    languages.set(grammar, await Parser.Language.load(path.join(grammarDir, grammar)));
  }
  if (!parsers.has(grammar)) {
    const parser = new Parser();
    parser.setLanguage(languages.get(grammar));
    parsers.set(grammar, parser);
  }
  return parsers.get(grammar);
}
