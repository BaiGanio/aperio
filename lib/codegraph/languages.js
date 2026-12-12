const LANG_SPEC = {
  py: {
    grammar: 'tree-sitter-python.wasm',
    fnTypes:     ['function_definition'],
    methodTypes: [],
    classTypes:  ['class_definition'],
    callTypes:   [{ type: 'call', fnField: 'function' }],
    importTypes: ['import_statement', 'import_from_statement'],
    sep: '.',
  },
  go: {
    grammar: 'tree-sitter-go.wasm',
    fnTypes:     ['function_declaration'],
    methodTypes: ['method_declaration'],
    classTypes:  ['type_declaration'],
    callTypes:   [{ type: 'call_expression', fnField: 'function' }],
    importTypes: ['import_declaration'],
    sep: '.',
  },
  rs: {
    grammar: 'tree-sitter-rust.wasm',
    fnTypes:     ['function_item'],
    methodTypes: [],
    classTypes:  ['struct_item', 'enum_item', 'trait_item', 'impl_item', 'mod_item'],
    callTypes:   [{ type: 'call_expression', fnField: 'function' }],
    importTypes: ['use_declaration'],
    sep: '::',
  },
  java: {
    grammar: 'tree-sitter-java.wasm',
    fnTypes:     [],
    methodTypes: ['method_declaration', 'constructor_declaration'],
    classTypes:  ['class_declaration', 'interface_declaration', 'enum_declaration'],
    callTypes:   [{ type: 'method_invocation', fnField: 'name' }],
    importTypes: ['import_declaration'],
    sep: '.',
  },
  kt: {
    grammar: 'tree-sitter-kotlin.wasm',
    fnTypes:     ['function_declaration'],
    methodTypes: [],
    classTypes:  ['class_declaration', 'object_declaration'],
    callTypes:   [{ type: 'call_expression', fnField: 'function' }],
    importTypes: ['import_header'],
    sep: '.',
  },
  c: {
    grammar: 'tree-sitter-c.wasm',
    fnTypes:     ['function_definition'],
    methodTypes: [],
    classTypes:  ['struct_specifier', 'union_specifier'],
    callTypes:   [{ type: 'call_expression', fnField: 'function' }],
    importTypes: ['preproc_include'],
    sep: '.',
  },
  cpp: {
    grammar: 'tree-sitter-cpp.wasm',
    fnTypes:     ['function_definition'],
    methodTypes: [],
    classTypes:  ['class_specifier', 'struct_specifier', 'union_specifier'],
    callTypes:   [{ type: 'call_expression', fnField: 'function' }],
    importTypes: ['preproc_include'],
    sep: '::',
  },
  cs: {
    grammar: 'tree-sitter-c_sharp.wasm',
    fnTypes:     [],
    methodTypes: ['method_declaration', 'constructor_declaration'],
    classTypes:  ['class_declaration', 'interface_declaration', 'struct_declaration', 'record_declaration'],
    callTypes:   [{ type: 'invocation_expression', fnField: 'function' }],
    importTypes: ['using_directive'],
    sep: '.',
  },
  rb: {
    grammar: 'tree-sitter-ruby.wasm',
    fnTypes:     ['method'],
    methodTypes: ['singleton_method'],
    classTypes:  ['class', 'module'],
    callTypes:   [{ type: 'call', fnField: 'method' }],
    importTypes: [],
    sep: '#',
  },
  php: {
    grammar: 'tree-sitter-php.wasm',
    fnTypes:     ['function_definition'],
    methodTypes: ['method_declaration'],
    classTypes:  ['class_declaration', 'interface_declaration', 'trait_declaration'],
    callTypes:   [
      { type: 'function_call_expression', fnField: 'function' },
      { type: 'member_call_expression',   fnField: 'name' },
    ],
    importTypes: ['namespace_use_declaration'],
    sep: '::',
  },
  swift: {
    grammar: 'tree-sitter-swift.wasm',
    fnTypes:     ['function_declaration'],
    methodTypes: [],
    classTypes:  ['class_declaration', 'protocol_declaration'],
    callTypes:   [{ type: 'call_expression', fnField: 'function' }],
    importTypes: ['import_declaration'],
    sep: '.',
  },
  sh: {
    grammar: 'tree-sitter-bash.wasm',
    fnTypes:     ['function_definition'],
    methodTypes: [],
    classTypes:  [],
    callTypes:   [],
    importTypes: [],
    sep: '.',
  },
};

const EXT_ALIAS = {
  pyi: 'py',
  cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
  h: 'c',
  kts: 'kt',
  rake: 'rb', gemspec: 'rb',
  bash: 'sh', zsh: 'sh',
  phtml: 'php',
};

export const SUPPORTED_EXTS = new Set([
  ...Object.keys(LANG_SPEC),
  ...Object.keys(EXT_ALIAS),
]);

export const JS_GRAMMARS = {
  js:  'tree-sitter-javascript.wasm',
  mjs: 'tree-sitter-javascript.wasm',
  cjs: 'tree-sitter-javascript.wasm',
  jsx: 'tree-sitter-javascript.wasm',
  ts:  'tree-sitter-typescript.wasm',
  tsx: 'tree-sitter-tsx.wasm',
};

export const JS_EXT = new Set(Object.keys(JS_GRAMMARS).map(ext => `.${ext}`));

export const CODE_EXTENSIONS = new Set([
  ...JS_EXT,
  ...[...SUPPORTED_EXTS].map(ext => `.${ext}`),
]);

export function specFor(ext) {
  return LANG_SPEC[EXT_ALIAS[ext] ?? ext] ?? null;
}
