// lib/terminal/attachments.js
// Stateless attachment helpers: reading a file off disk into the
// base64/mime shape the WS + agent paths expect, and the shared per-session
// scratch-workspace system directive.

import { existsSync, statSync } from "fs";
import { readFile } from "fs/promises";
import { extname, basename, resolve } from "path";
import { checkAttachmentSize } from "../helpers/attachmentLimits.js";

const MIME_BY_EXT = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
  ".gif": "image/gif", ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/**
 * Reads one file into the base64/mime shape the WS + agent paths expect.
 *
 * Async and bounded, both deliberately (S2.10). The previous version called
 * `readFileSync(abs).toString("base64")` with no size check at all, so it held
 * the raw buffer and the ~1.33x base64 string at once and blocked the event
 * loop for the whole read — and it called `statSync` *after* reading, so the
 * one number that could have refused the file was computed too late to help.
 * The size is now taken from `statSync` FIRST and an over-limit file returns
 * before anything is read or encoded. The limit itself is shared with the web
 * path via lib/helpers/attachmentLimits.js; there is exactly one budget.
 */
export async function readAttachment(filePath) {
  const abs  = resolve(filePath);
  if (!existsSync(abs)) return { error: `file not found: ${filePath}` };

  const stat = statSync(abs);
  if (stat.isDirectory()) return { error: `not a file: ${filePath}` };

  const name    = basename(abs);
  const verdict = checkAttachmentSize(stat.size, name);
  if (!verdict.ok) return { error: verdict.reason };

  const ext    = extname(abs).toLowerCase();
  const data   = (await readFile(abs)).toString("base64");
  const sizeKb = Math.round(stat.size / 1024);
  const type   = MIME_BY_EXT[ext] ?? "text/plain";
  return { name, data, type, sizeKb, ext };
}
