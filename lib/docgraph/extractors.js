const lazy = (load) => async (source, relPath) => (await load()).extract(source, relPath);

export const DOC_EXTRACTORS = {
  md: lazy(() => import('./extract-md.js')),
  html: lazy(() => import('./extract-html.js')),
  pdf: lazy(() => import('./extract-pdf.js')),
  docx: lazy(() => import('./extract-docx.js')),
  xlsx: lazy(() => import('./extract-xlsx.js')),
  pptx: lazy(() => import('./extract-pptx.js')),
  eml: lazy(() => import('./extract-eml.js')),
};
