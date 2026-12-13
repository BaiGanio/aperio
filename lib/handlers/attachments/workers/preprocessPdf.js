// mcp/lib/preprocessPdf.js
// Extract text from a PDF buffer for inline injection into the agent context.
//
// Strategy:
//   1. Try text extraction via pdfjs-dist (no CLI tools needed)
//   2. Per-page: if extracted text is too sparse, flag as scanned
//   3. Return a structured result the attachment router acts on
//
// Requires: npm install pdfjs-dist

import { MIN_CHARS_PER_PAGE, readPdfPages } from "../../../helpers/pdfPages.js";

// Hard cap: don't inline more than this into the context window.
const MAX_INLINE_CHARS = 80_000; // ~20K tokens

export async function extractPdfText(buffer, { _getDocument } = {}) {
  const { pageCount, meta, pages } = await readPdfPages(buffer, { openDocument: _getDocument });
  const title        = meta?.info?.Title ?? "";
  const scannedPages = [];
  const pageTexts    = pages.map((raw, index) => {
    if (raw.length >= MIN_CHARS_PER_PAGE) return raw;
    scannedPages.push(index + 1);
    return "";
  });

  const fullText  = pageTexts.join("\n\n").trim();
  const truncated = fullText.length > MAX_INLINE_CHARS;
  const text      = truncated ? fullText.slice(0, MAX_INLINE_CHARS) : fullText;
  const textCount = pageTexts.filter(Boolean).length;

  let type;
  if (textCount === 0 && scannedPages.length > 0) type = "scanned";
  else if (textCount === 0)                        type = "empty";
  else if (scannedPages.length === 0)              type = "text";
  else                                             type = "mixed";

  return { type, text, truncated, pageCount, scannedPages, title };
}