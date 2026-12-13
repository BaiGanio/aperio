import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createRequire } from "module";

GlobalWorkerOptions.workerSrc = createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");

export const MIN_CHARS_PER_PAGE = 30;

export async function readPdfPages(buffer, { openDocument = getDocument } = {}) {
  const data = new Uint8Array(buffer);
  let pdf;
  try {
    pdf = await openDocument({ data, verbosity: 0 }).promise;
  } catch (err) {
    throw new Error(`PDF could not be parsed: ${err.message}`);
  }
  const pageCount = pdf.numPages;
  const meta = await pdf.getMetadata().catch(() => ({}));
  const pages = [];
  for (let i = 1; i <= pageCount; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim());
  }
  return { pageCount, meta, pages };
}
