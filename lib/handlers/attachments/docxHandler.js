import mammoth from "mammoth";
import logger from "../../helpers/logger.js";
import { assertOfficeSize } from "../../helpers/officeSize.js";

export async function handleDocx(att, name, { _mammoth = mammoth, _assertSize = assertOfficeSize } = {}) {
  try {
    const buffer = Buffer.from(att.data, "base64");
    const sizeKb = Math.round(buffer.length / 1024);

    await _assertSize(buffer, "docx");
    const result = await _mammoth.convertToHtml({ buffer });

    const html = result.value?.trim();

    if (result.messages?.length) {
      result.messages.forEach(m => logger.warn(`mammoth [${name}]: ${m.message}`));
    }

    if (!html) {
      return {
        blocks: [],
        hint: `\n[System: DOCX file appears to be empty or image-only: ${name}]`,
        meta: { name, type: att.type || "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      };
    }

    logger.info(`📄 DOCX extracted: ${name} (${sizeKb}KB, ${html.length} chars)`);

    return {
      blocks: [
        {
          type: "text",
          text: `\n[Attached file: ${name} — content with structure preserved]\n${html}`,
        },
      ],
      hint: `\n[System: DOCX file attached in full: ${name} (${sizeKb}KB). Content is HTML with table/heading structure preserved. Use it directly — do not call unpack.py.]`,
      meta: { name, type: att.type || "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
    };
  } catch (err) {
    logger.error(`❌ DOCX extraction failed for ${name}: ${err.message}`);
    return {
      blocks: [],
      hint: `\n[System: Failed to parse DOCX: ${name} — ${err.message}]`,
      meta: { name, type: att.type || "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
    };
  }
}