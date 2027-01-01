import { extractRefs } from './extract-refs.js';

const lazy = (load) => async (source, relPath) => {
  const parsed = await (await load()).extract(source, relPath);
  for (const section of parsed.sections) section.refs = extractRefs(section.text);
  return parsed;
};

export const DOC_EXTRACTORS = {
  md: lazy(() => import('./extract-md.js')),
  html: lazy(() => import('./extract-html.js')),
  pdf: lazy(() => import('./extract-pdf.js')),
  docx: lazy(() => import('./extract-docx.js')),
  xlsx: lazy(() => import('./extract-xlsx.js')),
  pptx: lazy(() => import('./extract-pptx.js')),
  eml: lazy(() => import('./extract-eml.js')),
};
