// mcp/tools/files/generate.js — generate_xlsx, generate_docx.

import fs from "fs/promises";
import { join, basename } from "path";
import { v4 as uuidv4 } from "uuid";
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel,
  TableRow, TableCell, Table, WidthType,
} from "docx";
import { getArtifactWorkspace } from "../../../lib/helpers/artifactWorkspace.js";

async function artifactTarget(filename, ext) {
  const { dir: outDir, urlBase } = await getArtifactWorkspace();
  await fs.mkdir(outDir, { recursive: true });
  const safeName = basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  const finalName = safeName.endsWith(ext) ? safeName : safeName + ext;
  const outName = `${uuidv4().slice(0, 8)}-${finalName}`;
  return { finalName, outPath: join(outDir, outName), publicUrl: `${urlBase}/${outName}` };
}

async function artifactResult({ finalName, outPath, publicUrl }) {
  const stat = await fs.stat(outPath);
  const sizeKb = (stat.size / 1024).toFixed(1);
  return {
    content: [{
      type: "text",
      text: `APERIO_FILE:${JSON.stringify({ filename: finalName, url: publicUrl, sizeKb, path: outPath })}`,
    }],
  };
}

export async function generateXlsxHandler({ filename, sheets }) {
  try {
    const artifact = await artifactTarget(filename, ".xlsx");

    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();

    for (const sheet of sheets) {
      const ws = wb.addWorksheet(sheet.name || "Sheet1");

      if (sheet.headers?.length) {
        const headerRow = ws.addRow(sheet.headers);
        headerRow.eachCell(cell => {
          cell.font = { bold: true };
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8E8E8" } };
        });
      }

      for (const row of (sheet.rows ?? [])) {
        const rowValues = row.map(v => {
          if (typeof v === "string" && v.startsWith("=")) return { formula: v.slice(1) };
          return v ?? null;
        });
        ws.addRow(rowValues);
      }

      ws.columns.forEach(col => {
        let max = 10;
        col.eachCell?.({ includeEmpty: false }, cell => {
          const len = String(cell.value?.formula ?? cell.value ?? "").length;
          if (len > max) max = len;
        });
        col.width = Math.min(max + 2, 40);
      });
    }

    await wb.xlsx.writeFile(artifact.outPath);
    return artifactResult(artifact);
  } catch (err) {
    return { content: [{ type: "text", text: `❌ generate_xlsx failed: ${err.message}` }] };
  }
}

export async function generateDocxHandler({ filename, sections }) {
  try {
    const artifact = await artifactTarget(filename, ".docx");

    const children = [];

    for (const section of sections) {
      if (section.heading) {
        children.push(new Paragraph({
          text:    section.heading,
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 240, after: 120 },
        }));
      }
      for (const para of (section.paragraphs ?? [])) {
        if (typeof para === "string") {
          children.push(new Paragraph({ children: [new TextRun(para)], spacing: { after: 120 } }));
        } else if (para.type === "table" && Array.isArray(para.rows)) {
          const tableRows = para.rows.map(row =>
            new TableRow({
              children: row.map(cell =>
                new TableCell({
                  children: [new Paragraph({ children: [new TextRun(String(cell ?? ""))] })],
                  width: { size: Math.floor(9360 / row.length), type: WidthType.DXA },
                })
              ),
            })
          );
          children.push(new Table({ rows: tableRows, width: { size: 100, type: WidthType.PERCENTAGE } }));
        }
      }
    }

    const doc = new Document({ sections: [{ children }] });
    await fs.writeFile(artifact.outPath, await Packer.toBuffer(doc));
    return artifactResult(artifact);
  } catch (err) {
    return { content: [{ type: "text", text: `❌ generate_docx failed: ${err.message}` }] };
  }
}
