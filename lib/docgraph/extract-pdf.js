// lib/docgraph/extract-pdf.js
// PDF extractor via pdfjs-dist (already in deps). Mirrors the proven worker
// setup in lib/handlers/attachments/workers/preprocessPdf.js, but is
// indexing-shaped: one section per page (no truncation — a 100-page PDF must
// outline fully), no font-size heading heuristics in v1 (the brief endorses
// "page N" sections as the reliable fallback).
//
// Scanned pages (no extractable text) are skipped and reported in `summary`;
// the agent OCRs those on demand via the pdf / preprocess-image skills. Returns
// the shared shape plus an optional `summary`.

import { MIN_CHARS_PER_PAGE, readPdfPages } from '../helpers/pdfPages.js';

const baseName = (relPath) => relPath.split('/').pop().replace(/\.[^.]+$/, '');

export async function extract(input, relPath) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const { pageCount, meta, pages } = await readPdfPages(buffer);
  const title = (meta?.info?.Title || '').trim() || baseName(relPath);

  const sections = [];
  const scannedPages = [];
  pages.forEach((raw, index) => {
    const i = index + 1;
    if (raw.length < MIN_CHARS_PER_PAGE) {
      scannedPages.push(i);
      return;
    }
    sections.push({
      localId: sections.length + 1,
      parentLocalId: null,
      ord: sections.length,
      level: 1,
      heading: `Page ${i}`,
      text: raw,
    });
  });

  const summary = scannedPages.length
    ? `${scannedPages.length}/${pageCount} page(s) have no extractable text (scanned/image-only: ${scannedPages.slice(0, 20).join(', ')}${scannedPages.length > 20 ? '…' : ''}). Open with the pdf / preprocess-image skill to OCR.`
    : null;

  return { title, sections, refs: [], summary };
}
