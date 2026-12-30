import { z } from "zod";
import { copyFile, readFile, stat } from "fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve } from "path";
import { isReadPathAllowed, isSecretFile, isWritePathAllowed, realpathSafe } from "../../lib/routes/paths.js";
import { assertOfficeSize, OfficeSizeError } from "../../lib/helpers/officeSize.js";
import { installHint } from "../../lib/helpers/capabilities.js";
import { findSoffice, MACROS, runOfficeJob } from "./office/libreoffice.js";

const PDF_SOURCES = [".docx", ".doc", ".odt", ".rtf", ".pptx", ".ppt", ".odp", ".xlsx", ".xls", ".ods"];
const JOB_SOURCES = { to_pdf: PDF_SOURCES, recalc: [".xlsx"], accept_changes: [".docx"] };
const EXCEL_ERRORS = ["#VALUE!", "#DIV/0!", "#REF!", "#NAME?", "#NULL!", "#NUM!", "#N/A"];
const MAX_ERROR_LOCATIONS = 20;

const reply = (text) => ({ content: [{ type: "text", text }] });

function jobPlan(job, source, output) {
  const stem = basename(source, extname(source));
  if (job === "to_pdf") {
    const outDir = output ? resolve(output) : dirname(source);
    return { outDir, target: join(outDir, `${stem}.pdf`), args: ["--convert-to", "pdf", "--outdir", outDir, source] };
  }
  const fallback = job === "accept_changes" ? join(dirname(source), `${stem}-accepted.docx`) : source;
  const target = output ? resolve(output) : fallback;
  return { target, args: [MACROS[job], target] };
}

function cellErrorText(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "formula" in value) {
    const result = value.result;
    return result && typeof result === "object" ? String(result.error ?? "") : String(result ?? "");
  }
  return "";
}

export async function scanWorkbook(path) {
  const { default: ExcelJS } = await import("exceljs");
  const buffer = await readFile(path);
  await assertOfficeSize(buffer, "xlsx");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const found = new Map(EXCEL_ERRORS.map((name) => [name, []]));
  let totalFormulas = 0;
  workbook.eachSheet((sheet) => {
    sheet.eachRow((row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        if (cell.value && typeof cell.value === "object" && "formula" in cell.value) totalFormulas++;
        const text = cellErrorText(cell.value);
        const error = EXCEL_ERRORS.find((name) => text.includes(name));
        if (error) found.get(error).push(`${sheet.name}!${cell.address}`);
      });
    });
  });
  const summary = {};
  let totalErrors = 0;
  for (const [name, locations] of found) {
    if (!locations.length) continue;
    totalErrors += locations.length;
    summary[name] = { count: locations.length, locations: locations.slice(0, MAX_ERROR_LOCATIONS) };
  }
  return {
    status: totalErrors === 0 ? "success" : "errors_found",
    total_errors: totalErrors,
    total_formulas: totalFormulas,
    ...(totalErrors ? { error_summary: summary } : {}),
  };
}

async function scanReport(path) {
  try {
    return JSON.stringify(await scanWorkbook(path), null, 2);
  } catch (err) {
    if (!(err instanceof OfficeSizeError)) throw err;
    return "The workbook is too big to check for formula errors.";
  }
}

async function refusal(job, source, output) {
  const allowed = JOB_SOURCES[job];
  if (!allowed) return `❌ Unknown job: ${job}. Use to_pdf, recalc or accept_changes.`;
  if (!isAbsolute(source)) return "❌ input must be an absolute path.";
  if (output !== undefined && !isAbsolute(output)) return "❌ output must be an absolute path.";
  const real = await realpathSafe(source);
  if (isSecretFile(source) || isSecretFile(real) || !(await isReadPathAllowed(source))) {
    return `❌ Not allowed to read ${source}: it is outside the allowed folders or a secret file.`;
  }
  if (![source, real].every((path) => allowed.includes(extname(path).toLowerCase()))) return `❌ ${job} takes only ${allowed.join(", ")} files.`;
  const info = await stat(source).catch(() => null);
  if (!info?.isFile()) return `❌ File not found: ${source}`;
  if (info.size === 0) return `❌ The file is empty: ${source}`;
  return null;
}

async function targetRefusal(job, source, { target, outDir }) {
  if (job !== "to_pdf" && extname(target).toLowerCase() !== extname(source).toLowerCase()) {
    return `❌ output for ${job} must be a ${extname(source)} file.`;
  }
  if (outDir && !(await stat(outDir).catch(() => null))?.isDirectory()) return `❌ Output folder not found: ${outDir}`;
  if (isSecretFile(target) || isSecretFile(await realpathSafe(target)) || !(await isWritePathAllowed(target))) {
    return `❌ Not allowed to write ${target}: it is outside the allowed folders or a secret file.`;
  }
  return null;
}

export async function officeConvertHandler({ job, input, output }) {
  const early = await refusal(job, input, output);
  if (early) return reply(early);
  const source = await realpathSafe(resolve(input));
  const plan = jobPlan(job, source, output);
  const late = await targetRefusal(job, source, plan);
  if (late) return reply(late);
  const soffice = findSoffice();
  if (!soffice) return reply(`⚠️ LibreOffice is not installed, so ${job} cannot run. Install it: ${installHint("libreoffice")}`);
  if (plan.target !== source && job !== "to_pdf") await copyFile(source, plan.target);
  const started = Date.now();
  let result;
  try {
    result = await runOfficeJob(soffice, plan.args);
  } catch (err) {
    return reply(`❌ LibreOffice could not start: ${err.message}`);
  }
  if (result.spawnError) return reply(`❌ LibreOffice could not start: ${result.spawnError.message}`);
  if (result.timedOut) return reply(`❌ LibreOffice timed out on ${source}.`);
  const written = await stat(plan.target).catch(() => null);
  if (result.exitCode !== 0 || !written?.size || written.mtimeMs < started) {
    return reply(`❌ LibreOffice did not write ${plan.target} (exit ${result.exitCode}). ${result.stderr || result.stdout || ""}`.trim());
  }
  if (job === "recalc") return reply(`✅ Recalculated: ${plan.target}\n${await scanReport(plan.target)}`);
  return reply(`✅ ${job === "to_pdf" ? "PDF" : "Clean document"} saved at: ${plan.target}`);
}

export function register(server) {
  server.registerTool(
    "office_convert",
    {
      description: "Run LibreOffice on an office file with one fixed job. to_pdf: convert .docx, .pptx, .xlsx, .odt and similar files to PDF; output is a folder (default: the input's folder). recalc: recalculate every formula in an .xlsx and report formula errors as JSON; output is an optional .xlsx copy (default: update the input in place). accept_changes: accept all tracked changes in a .docx; output is the clean .docx (default: <name>-accepted.docx next to the input). Paths must be absolute and inside the allowed folders. For slide pictures: to_pdf, then run pdftoppm on the PDF with run_shell. If LibreOffice is not installed, the call says so; that is not an error in your work.",
      inputSchema: z.object({
        job: z.enum(["to_pdf", "recalc", "accept_changes"]).describe("What to do"),
        input: z.string().min(1).describe("Absolute path to the source file"),
        output: z.string().min(1).optional().describe("to_pdf: output folder. recalc / accept_changes: output file path"),
      }).strict(),
    },
    officeConvertHandler,
  );
}
