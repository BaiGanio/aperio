#!/usr/bin/env node
import { readFile, writeFile } from "fs/promises";
import { PDFDocument, degrees } from "pdf-lib";

const USAGE = [
  "Usage:",
  "  pdf_pages.js merge  <out.pdf> <in1.pdf> <in2.pdf> [...]",
  "  pdf_pages.js split  <in.pdf> <out.pdf> <pages>            pages like 1-5,8",
  "  pdf_pages.js rotate <in.pdf> <out.pdf> <90|180|270> [pages]",
].join("\n");

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parsePages(spec, pageCount) {
  if (!spec) return [...Array(pageCount).keys()];
  const pages = [];
  for (const part of spec.split(",")) {
    const [from, to = from] = part.split("-").map((n) => Number.parseInt(n, 10));
    if (!(from >= 1) || !(to >= from) || to > pageCount) fail(`Bad page range "${part}" (the PDF has ${pageCount} pages)`);
    for (let p = from; p <= to; p++) pages.push(p - 1);
  }
  return pages;
}

async function load(path) {
  return PDFDocument.load(await readFile(path));
}

async function copyInto(target, source, indices) {
  const copied = await target.copyPages(source, indices);
  for (const page of copied) target.addPage(page);
}

async function merge(out, inputs) {
  if (inputs.length < 2) fail(USAGE);
  const doc = await PDFDocument.create();
  for (const path of inputs) {
    const source = await load(path);
    await copyInto(doc, source, source.getPageIndices());
  }
  await writeFile(out, await doc.save());
  return `Merged ${inputs.length} files (${doc.getPageCount()} pages) into ${out}`;
}

async function split(input, out, spec) {
  if (!spec) fail(USAGE);
  const source = await load(input);
  const doc = await PDFDocument.create();
  await copyInto(doc, source, parsePages(spec, source.getPageCount()));
  await writeFile(out, await doc.save());
  return `Wrote ${doc.getPageCount()} pages to ${out}`;
}

async function rotate(input, out, angle, spec) {
  const turn = Number.parseInt(angle, 10);
  if (![90, 180, 270].includes(turn)) fail(USAGE);
  const doc = await load(input);
  const indices = parsePages(spec, doc.getPageCount());
  for (const i of indices) {
    const page = doc.getPage(i);
    page.setRotation(degrees((page.getRotation().angle + turn) % 360));
  }
  await writeFile(out, await doc.save());
  return `Rotated ${indices.length} pages by ${turn} degrees into ${out}`;
}

const [command, ...args] = process.argv.slice(2);
const actions = {
  merge: () => merge(args[0], args.slice(1)),
  split: () => split(args[0], args[1], args[2]),
  rotate: () => rotate(args[0], args[1], args[2], args[3]),
};
if (!actions[command] || args.length < 2) fail(USAGE);
try {
  console.log(await actions[command]());
} catch (err) {
  fail(`pdf_pages ${command} failed: ${err.message}`);
}
