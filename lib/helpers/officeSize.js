import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";

const MB = 1024 * 1024;
const STORED = 0;
const DEFLATED = 8;
const LESS_THAN = 0x3c;
const SLIDE_PART = /^ppt\/(?:slides\/slide|notesSlides\/notesSlide)\d+\.xml$/;

const LIMITS = {
  docx: { bytes: 50 * MB, tags: 500_000, entries: 2_000 },
  pptx: { bytes: 50 * MB, tags: 1_000_000, entries: 20_000, part: SLIDE_PART },
  xlsx: { bytes: 100 * MB, tags: 4_000_000, entries: 20_000 },
};

export const MAX_DOCX_FILE_BYTES = LIMITS.docx.bytes;

const inflate = promisify(inflateRaw);

export class OfficeSizeError extends Error {}

const tooBig = () => new OfficeSizeError("The file expands beyond the size limit.");

function startsTag(byte) {
  return byte >= 0x80 || byte === 0x2f || byte === 0x3a || byte === 0x5f
    || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
}

function countTags(data) {
  let tags = 0;
  for (let at = data.indexOf(LESS_THAN); at !== -1; at = data.indexOf(LESS_THAN, at + 1)) {
    if (startsTag(data[at + 1])) tags++;
  }
  return tags;
}

async function unpack(entry, room) {
  const { method, size } = entry.header;
  if (size > room) throw tooBig();
  const packed = entry.getCompressedData();
  if (method === STORED) return packed;
  if (method !== DEFLATED) throw new Error("Unsupported zip compression.");
  try {
    return await inflate(packed, { maxOutputLength: Math.max(room, 1) });
  } catch (err) {
    if (err.code === "ERR_BUFFER_TOO_LARGE") throw tooBig();
    throw err;
  }
}

export async function assertOfficeSize(buffer, kind) {
  const { default: AdmZip } = await import("adm-zip");
  const limit = LIMITS[kind];
  const entries = new AdmZip(buffer).getEntries().filter(entry => !entry.isDirectory);
  if (entries.length > limit.entries) throw new OfficeSizeError("The file has too many entries.");
  let bytes = 0;
  let tags = 0;
  for (const entry of entries) {
    if (limit.part && !limit.part.test(entry.entryName)) continue;
    const data = await unpack(entry, limit.bytes - bytes);
    bytes += data.length;
    tags += countTags(data);
    if (bytes > limit.bytes || tags > limit.tags) throw tooBig();
  }
}
