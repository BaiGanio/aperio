import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import mammoth from "mammoth";
import sanitizeHtml from "sanitize-html";

import { ArtifactActionError, resolveGeneratedArtifactUrl } from "./artifactActions.js";
import { assertOfficeSize, OfficeSizeError } from "./officeSize.js";

const MAX_FILE_BYTES = 10 * 1024 * 1024;

// Mammoth emits embedded DOCX images as `data:image/...;base64,...` <img src>
// — only raster types here, never `image/svg+xml` (an SVG data URI can carry
// a <script>, and some browsers do execute it in an <img>).
const DATA_IMAGE_SRC_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/]+=*$/i;

const SANITIZE_OPTIONS = {
  allowedTags: [
    "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
    "strong", "b", "em", "i", "u", "s", "sub", "sup",
    "ul", "ol", "li", "blockquote", "pre", "code",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td",
    "a", "img",
  ],
  allowedAttributes: {
    a: ["href", "title"],
    img: ["src", "alt", "title"],
    th: ["colspan", "rowspan"],
    td: ["colspan", "rowspan"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { img: ["http", "https", "data"] },
  transformTags: {
    img: (tagName, attribs) => {
      if (attribs.src?.startsWith("data:") && !DATA_IMAGE_SRC_RE.test(attribs.src)) {
        delete attribs.src;
      }
      return { tagName, attribs };
    },
  },
};

/** Convert a generated DOCX artifact to inert, bounded HTML for browser preview. */
export async function previewDocumentArtifact(url, {
  root = process.cwd(),
  resolveArtifact = resolveGeneratedArtifactUrl,
  convertToHtml = input => mammoth.convertToHtml(input),
  checkDocxBounds = buffer => assertOfficeSize(buffer, "docx"),
} = {}) {
  let pathname;
  try { pathname = decodeURIComponent(new URL(String(url || ""), "http://aperio.local").pathname); }
  catch { throw new ArtifactActionError("Invalid document artifact URL."); }
  if (extname(pathname).toLowerCase() !== ".docx") {
    throw new ArtifactActionError("Only .docx artifacts can be previewed as documents.", 415);
  }

  const path = await resolveArtifact(url, root);
  const stats = await stat(path);
  if (stats.size > MAX_FILE_BYTES) {
    throw new ArtifactActionError("Document is too large to preview (10 MB maximum).", 413);
  }

  try {
    const buffer = await readFile(path);
    await checkDocxBounds(buffer);
    const result = await convertToHtml({ buffer });
    return {
      path,
      html: sanitizeHtml(result.value || "", SANITIZE_OPTIONS),
      warnings: (result.messages || []).map(message => String(message.message || message)).slice(0, 20),
    };
  } catch (error) {
    if (error instanceof OfficeSizeError) throw new ArtifactActionError(error.message, 413);
    throw new ArtifactActionError("Document could not be parsed.", 422);
  }
}
