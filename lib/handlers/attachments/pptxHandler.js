import AdmZip from "adm-zip";
import logger from "../../helpers/logger.js";
import { assertOfficeSize } from "../../helpers/officeSize.js";
import { XMLParser } from "fast-xml-parser";

function entriesInOrder(entries, pattern) {
  const indexOf = (entry) => parseInt(entry.entryName.match(/\d+/)?.[0] ?? "0");
  return entries.filter(e => pattern.test(e.entryName)).sort((a, b) => indexOf(a) - indexOf(b));
}

export async function handlePptx(att, name) {
  try {
    const buffer = Buffer.from(att.data, "base64");
    const sizeKb = Math.round(buffer.length / 1024);

    await assertOfficeSize(buffer, "pptx");
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();

    const slideEntries = entriesInOrder(entries, /^ppt\/slides\/slide\d+\.xml$/);
    const notesEntries = entriesInOrder(entries, /^ppt\/notesSlides\/notesSlide\d+\.xml$/);

    if (slideEntries.length === 0) {
      return {
        blocks: [],
        hint: `\n[System: No slides found in PPTX: ${name}]`,
        meta: { name, type: att.type || "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
      };
    }

    const parser = new XMLParser({ ignoreAttributes: false });

    /**
     * Recursively walk a parsed XML node and collect all <a:t> text values.
     */
    function extractText(node) {
      if (typeof node === "string") return node;
      if (typeof node !== "object" || node === null) return "";
      const parts = [];
      for (const [key, val] of Object.entries(node)) {
        if (key === "a:t") {
          if (Array.isArray(val)) parts.push(...val.map(String));
          else parts.push(String(val));
        } else {
          parts.push(extractText(val));
        }
      }
      return parts.filter(Boolean).join(" ");
    }

    const slideTexts = [];

    for (let i = 0; i < slideEntries.length; i++) {
      const slideNum = i + 1;
      const slideXml = slideEntries[i].getData().toString("utf8");
      const parsed = parser.parse(slideXml);
      const slideText = extractText(parsed).replace(/\s+/g, " ").trim();

      let notesText = "";
      if (notesEntries[i]) {
        const notesXml = notesEntries[i].getData().toString("utf8");
        const notesParsed = parser.parse(notesXml);
        notesText = extractText(notesParsed).replace(/\s+/g, " ").trim();
      }

      let slideBlock = `--- Slide ${slideNum} ---\n${slideText || "(no text)"}`;
      if (notesText) slideBlock += `\n[Speaker notes: ${notesText}]`;
      slideTexts.push(slideBlock);
    }

    const fullText = slideTexts.join("\n\n");

    logger.info(`📊 PPTX extracted: ${name} (${sizeKb}KB, ${slideEntries.length} slides)`);

    return {
      blocks: [
        {
          type: "text",
          text: `\n[Attached file: ${name} — ${slideEntries.length} slides]\n\`\`\`\n${fullText}\n\`\`\``,
        },
      ],
      hint: `\n[System: PPTX file attached in full: ${name} (${sizeKb}KB, ${slideEntries.length} slides)]`,
      meta: { name, type: att.type || "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
    };
  } catch (err) {
    logger.error(`❌ PPTX extraction failed for ${name}: ${err.message}`);
    return {
      blocks: [],
      hint: `\n[System: Failed to parse PPTX: ${name} — ${err.message}]`,
      meta: { name, type: att.type || "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
    };
  }
}