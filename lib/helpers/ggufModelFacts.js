import { closeSync, existsSync, fstatSync, openSync, readSync, readdirSync, readFileSync, statSync } from "fs";
import { basename, join, resolve } from "path";
import { LLAMACPP_SLOTS, MTP_DRAFT_TOKENS } from "./llamacpp/slots.js";
import { isGgufWeightsFile, isMmprojFile, isMtpDrafterFile } from "./ggufFiles.js";

const GIB = 1024 ** 3;
const GGUF_TYPES = { UINT8: 0, INT8: 1, UINT16: 2, INT16: 3, UINT32: 4, INT32: 5, FLOAT32: 6, BOOL: 7, STRING: 8, ARRAY: 9, UINT64: 10, INT64: 11, FLOAT64: 12 };
const FIXED_BYTES = new Map([[0, 1], [1, 1], [2, 2], [3, 2], [4, 4], [5, 4], [6, 4], [7, 1], [10, 8], [11, 8], [12, 8]]);

const READ_BLOCK_BYTES = 1024 ** 2;
const MAX_KEPT_ITEMS = 512;

class Reader {
  constructor(fd) { this.fd = fd; this.pos = 0; this.block = Buffer.alloc(0); this.blockStart = 0; }
  load(n) {
    const block = Buffer.allocUnsafe(Math.max(n, READ_BLOCK_BYTES));
    this.block = block.subarray(0, readSync(this.fd, block, 0, block.length, this.pos));
    this.blockStart = this.pos;
    if (this.block.length < n) throw new Error("truncated GGUF header");
  }
  bytes(n) {
    if (this.pos < this.blockStart || this.pos + n > this.blockStart + this.block.length) this.load(n);
    const start = this.pos - this.blockStart;
    this.pos += n;
    return this.block.subarray(start, start + n);
  }
  u32() { return this.bytes(4).readUInt32LE(); }
  u64() { const n = this.bytes(8).readBigUInt64LE(); if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("GGUF integer exceeds safe range"); return Number(n); }
  str() { return this.bytes(this.u64()).toString("utf8"); }
  scalar(type) {
    const b = this.bytes(FIXED_BYTES.get(type));
    if (type === GGUF_TYPES.UINT8) return b.readUInt8();
    if (type === GGUF_TYPES.INT8) return b.readInt8();
    if (type === GGUF_TYPES.UINT16) return b.readUInt16LE();
    if (type === GGUF_TYPES.INT16) return b.readInt16LE();
    if (type === GGUF_TYPES.UINT32) return b.readUInt32LE();
    if (type === GGUF_TYPES.INT32) return b.readInt32LE();
    if (type === GGUF_TYPES.FLOAT32) return b.readFloatLE();
    if (type === GGUF_TYPES.BOOL) return b.readUInt8() !== 0;
    if (type === GGUF_TYPES.UINT64) return Number(b.readBigUInt64LE());
    if (type === GGUF_TYPES.INT64) return Number(b.readBigInt64LE());
    if (type === GGUF_TYPES.FLOAT64) return b.readDoubleLE();
    throw new Error(`unsupported GGUF scalar type ${type}`);
  }
  value(type, keep = true) {
    if (type === GGUF_TYPES.STRING) {
      if (keep) return this.str();
      const length = this.u64();
      this.pos += length;
      return undefined;
    }
    if (type === GGUF_TYPES.ARRAY) {
      const itemType = this.u32(); const count = this.u64();
      if (FIXED_BYTES.has(itemType)) {
        if (keep && count <= MAX_KEPT_ITEMS) { const out = []; for (let i = 0; i < count; i++) out.push(this.scalar(itemType)); return out; }
        this.pos += FIXED_BYTES.get(itemType) * count; return undefined;
      }
      const out = keep && count <= MAX_KEPT_ITEMS ? [] : null;
      for (let i = 0; i < count; i++) { const v = this.value(itemType, out !== null); if (out) out.push(v); }
      return out ?? undefined;
    }
    return this.scalar(type);
  }
}

const RELEVANT_SUFFIXES = ["block_count", "context_length", "embedding_length", "attention.head_count", "attention.head_count_kv", "attention.key_length", "attention.value_length", "attention.indexer.key_length", "attention.key_length_swa", "attention.value_length_swa", "attention.sliding_window", "attention.sliding_window_pattern", "attention.shared_kv_layers", "attention.recurrent_layers", "full_attention_interval", "nextn_predict_layers", "ssm.inner_size", "ssm.state_size", "ssm.conv_kernel", "expert_count", "expert_used_count", "chat_template"];
const KEPT_KEYS = new Set(["general.architecture", "general.alignment"]);
const DEFAULT_ALIGNMENT = 32;
const LAZY_TABLE_TENSORS = ["per_layer_token_embd"];
const LAZY_TABLE_MIN_BYTES = 4 * GIB;
const MTP_HEAD_TENSOR = /\.nextn\./;
const ENGINE_BATCH_CELLS = 512;
const LOOKUP_TABLE_DIR = "engram";
const SPLIT_SHARD = /^(.*)-\d{5}-of-(\d{5})(\.gguf)$/i;
const QUANT_TAG = /[-.]((?:UD-)?[A-Z0-9_]+)(?:-\d{5}-of-\d{5})?\.gguf$/i;

function readTensorInfos(r, count, meta) {
  const infos = [];
  for (let i = 0; i < count; i++) {
    const name = r.str();
    const dims = r.u32();
    r.pos += 8 * dims;
    r.u32();
    infos.push({ name, offset: r.u64() });
  }
  const alignment = Number(meta["general.alignment"]) || DEFAULT_ALIGNMENT;
  const dataBytes = fstatSync(r.fd).size - Math.ceil(r.pos / alignment) * alignment;
  infos.sort((a, b) => a.offset - b.offset);
  return infos.map((t, i) => ({ name: t.name, bytes: Math.max(0, (infos[i + 1]?.offset ?? dataBytes) - t.offset) }));
}

export function readGgufHeader(path, { tensors = false } = {}) {
  const fd = openSync(path, "r");
  try {
    const r = new Reader(fd);
    if (r.bytes(4).toString("ascii") !== "GGUF") throw new Error("not a GGUF file");
    const version = r.u32(); if (version < 2 || version > 3) throw new Error(`unsupported GGUF version ${version}`);
    const tensorCount = r.u64();
    const kvCount = r.u64();
    const meta = {};
    for (let i = 0; i < kvCount; i++) {
      const key = r.str(); const type = r.u32();
      const keep = KEPT_KEYS.has(key) || RELEVANT_SUFFIXES.some(s => key.endsWith(`.${s}`));
      const value = r.value(type, keep);
      if (keep) meta[key] = value;
    }
    return { meta, tensors: tensors ? readTensorInfos(r, tensorCount, meta) : [] };
  } finally { closeSync(fd); }
}

const modelHeaders = new Map();

function modelHeader(path) {
  const { size, mtimeMs } = statSync(path);
  const known = modelHeaders.get(path);
  if (known?.size === size && known.mtimeMs === mtimeMs) return known;
  const { meta, tensors } = readGgufHeader(path, { tensors: true });
  const header = { size, mtimeMs, meta, lazyBytes: lazyTableBytes(tensors), mtpHead: tensors.some(t => MTP_HEAD_TENSOR.test(t.name)) };
  modelHeaders.set(path, header);
  return header;
}

export function readGgufMetadata(path) {
  return modelHeader(path).meta;
}

function lazyTableBytes(tensors) {
  return tensors
    .filter(t => t.bytes > LAZY_TABLE_MIN_BYTES && LAZY_TABLE_TENSORS.some(name => t.name.startsWith(`${name}.`)))
    .reduce((sum, t) => sum + t.bytes, 0);
}

function attentionDims(g) {
  const heads = Number(g("attention.head_count"));
  const embed = Number(g("embedding_length"));
  const keyDim = Number(g("attention.key_length") ?? (embed && heads ? embed / heads : 0));
  const valueDim = Number(g("attention.value_length") ?? keyDim);
  const slidingDims = Number(g("attention.key_length_swa") ?? keyDim) + Number(g("attention.value_length_swa") ?? valueDim);
  const indexDim = Number(g("attention.indexer.key_length")) || 0;
  return { heads, keyDim, valueDim, slidingDims, indexDim };
}

function sumHeads(heads) {
  return heads.reduce((a, n) => a + n, 0);
}

function kvFromLayers(perLayer, isSliding, window, headBytes, slidingHeadBytes) {
  const globalSum = sumHeads(perLayer.filter((_, i) => !isSliding(i)));
  const slidingSum = sumHeads(perLayer.filter((_, i) => isSliding(i)));
  const slidingCells = window * LLAMACPP_SLOTS + ENGINE_BATCH_CELLS;
  return { kvBytesPerToken: globalSum * headBytes, kvFixedGB: slidingSum * slidingCells * slidingHeadBytes / GIB };
}

function slidingLayerTest(perLayer, pattern) {
  if (Array.isArray(pattern)) return i => Boolean(pattern[i]);
  const globalHeads = Math.min(...perLayer.filter(n => n > 0));
  return i => perLayer[i] !== globalHeads;
}

function kvSizing(kvHeadMeta, { blocks, kvLayers, headBytes, slidingHeadBytes }, g) {
  const window = Number(g("attention.sliding_window")) || 0;
  const pattern = g("attention.sliding_window_pattern");
  const hasPattern = window > 0 && Array.isArray(pattern) && pattern.length === blocks;
  if (!Array.isArray(kvHeadMeta) && !hasPattern) {
    const kvHeads = Number(kvHeadMeta);
    return kvHeads ? { kvBytesPerToken: kvLayers * kvHeads * headBytes, kvFixedGB: 0 } : null;
  }
  const heads = Array.isArray(kvHeadMeta) ? kvHeadMeta : Array(blocks).fill(kvHeadMeta);
  const ownLayers = heads.length - (Number(g("attention.shared_kv_layers")) || 0);
  const perLayer = heads.slice(0, ownLayers).map(Number).filter(Number.isFinite);
  if (!sumHeads(perLayer)) return null;
  const isSliding = window > 0 ? slidingLayerTest(perLayer, hasPattern ? pattern : null) : () => false;
  return kvFromLayers(perLayer, isSliding, window, headBytes, slidingHeadBytes);
}

function recurrentLayerCount(blocks, interval, draftLayers, g) {
  const listed = g("attention.recurrent_layers");
  if (Array.isArray(listed)) return listed.filter(Boolean).length;
  const heads = g("attention.head_count_kv");
  if (Array.isArray(heads)) return heads.filter(n => n === 0).length;
  const layers = blocks - draftLayers;
  return layers - Math.floor(layers / interval);
}

function recurrentStateGB(blocks, interval, g) {
  const inner = Number(g("ssm.inner_size")) || 0;
  const draftLayers = Number(g("nextn_predict_layers")) || 0;
  const undoRows = draftLayers ? MTP_DRAFT_TOKENS + 1 : 0;
  const convRows = Math.max(0, (Number(g("ssm.conv_kernel")) || 0) - 1) + undoRows;
  const valuesPerLayer = inner * ((Number(g("ssm.state_size")) || 0) + 2 * convRows);
  return LLAMACPP_SLOTS * recurrentLayerCount(blocks, interval, draftLayers, g) * valuesPerLayer * 4 / GIB;
}

function factsFromMeta(meta, path) {
  const arch = meta["general.architecture"];
  if (!arch) return null;
  const g = suffix => meta[`${arch}.${suffix}`];
  const blocks = Number(g("block_count"));
  const interval = Number(g("full_attention_interval")) || 1;
  const kvLayers = interval > 1 ? Math.ceil(blocks / interval) : blocks;
  const { heads, keyDim, valueDim, slidingDims, indexDim } = attentionDims(g);
  if (!blocks || !keyDim || !valueDim) return null;
  const kv = kvSizing(g("attention.head_count_kv") ?? heads, { blocks, kvLayers, headBytes: (keyDim + valueDim + indexDim) * 2, slidingHeadBytes: slidingDims * 2 }, g);
  if (!kv) return null;
  return {
    sizeGB: statSync(path).size / GIB,
    maxContext: Number(g("context_length")) || 32768,
    ...kv,
    kvFixedGB: kv.kvFixedGB + recurrentStateGB(blocks, interval, g),
    architecture: Number(g("expert_count")) > 0 ? "moe" : "dense",
    source: "gguf",
    path,
    kvLayers,
  };
}

function repoCacheDir(model, cacheRoot) {
  const repo = String(model).split(":")[0];
  if (!repo.includes("/")) return null;
  return join(cacheRoot, "models--" + repo.replaceAll("/", "--"));
}

// Shared by findCachedGguf and hasCachedMmproj so both walk the exact same
// repo→cache-dir + refs/main→snapshots/<rev> resolution. Returns null (no
// throw) for an uncached repo, a bare alias with no "/", or a broken refs file
// — never touches disk beyond the refs/main read and the snapshot dir's own
// existence check.
export function resolveSnapshotDir(model, cacheRoot) {
  const root = repoCacheDir(model, cacheRoot);
  if (!root) return null;
  let revision;
  try { revision = readFileSync(join(root, "refs", "main"), "utf8").trim(); } catch { return null; }
  const snapshot = join(root, "snapshots", revision);
  return existsSync(snapshot) ? snapshot : null;
}

function ggufWeightsInSnapshot(snapshot) {
  return readdirSync(snapshot, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === LOOKUP_TABLE_DIR) return [];
    if (entry.isDirectory()) return readdirSync(join(snapshot, entry.name)).filter(isGgufWeightsFile).map(name => join(entry.name, name));
    return isGgufWeightsFile(entry.name) ? [entry.name] : [];
  });
}

function isCompleteFamily(shards) {
  const split = basename(shards[0]).match(SPLIT_SHARD);
  return !split || shards.length === Number(split[2]);
}

export function cachedWeightFamilies(snapshot) {
  return ggufWeightsInSnapshot(snapshot)
    .map(file => join(snapshot, file))
    .map(path => ({ path, shards: shardFamily(path) }))
    .filter(({ path, shards }) => shards[0] === path && isCompleteFamily(shards))
    .map(({ shards }) => shards);
}

export function familySizeGB(shards) {
  return shards.reduce((sum, shard) => sum + statSync(shard).size, 0) / GIB;
}

export function modelIdForFile(repo, name) {
  const quant = name.match(QUANT_TAG)?.[1];
  return quant ? `${repo}:${quant}` : repo;
}

export function findCachedGguf(model, cacheRoot) {
  if (String(model).toLowerCase().endsWith(".gguf") && existsSync(model)) return resolve(model);
  const snapshot = resolveSnapshotDir(model, cacheRoot);
  if (!snapshot) return null;
  let files;
  try { files = ggufWeightsInSnapshot(snapshot); } catch { return null; }
  const quant = String(model).split(":")[1]?.toLowerCase();
  if (quant) files = files.filter(f => f.toLowerCase().includes(quant));
  if (!files.length) return null;
  files.sort((a, b) => statSync(join(snapshot, b)).size - statSync(join(snapshot, a)).size);
  const split = files[0].match(SPLIT_SHARD);
  const firstShard = split ? `${split[1]}-00001-of-${split[2]}${split[3]}` : files[0];
  return join(snapshot, files.includes(firstShard) ? firstShard : files[0]);
}

function cachedCompanionFile(model, cacheRoot, isCompanion) {
  const isBareFile = String(model).toLowerCase().endsWith(".gguf") && existsSync(model);
  const dir = isBareFile ? resolve(model, "..") : resolveSnapshotDir(model, cacheRoot);
  if (!dir) return null;
  let files;
  try { files = readdirSync(dir); } catch { return null; }
  if (isBareFile && files.filter(isGgufWeightsFile).length > 1) return null;
  const hit = files.find(isCompanion);
  return hit ? join(dir, hit) : null;
}

export function hasCachedMmproj(model, cacheRoot) {
  return cachedCompanionFile(model, cacheRoot, isMmprojFile);
}

export function hasCachedMtpDrafter(model, cacheRoot) {
  return cachedCompanionFile(model, cacheRoot, isMtpDrafterFile);
}

export function chatTemplateCapabilities(path) {
  let template;
  try { template = readGgufMetadata(path)["tokenizer.chat_template"]; } catch { template = undefined; }
  if (typeof template !== "string") return { tools: true, thinks: false, inlineThink: false };
  return {
    tools: /\btools\b|\btool_call\b/.test(template),
    thinks: template.includes("enable_thinking"),
    inlineThink: template.includes("<think>"),
  };
}

export function hasToolCallingTemplate(path) {
  return chatTemplateCapabilities(path).tools;
}

function shardHeader(path) {
  try {
    return modelHeader(path);
  } catch {
    return { lazyBytes: 0, mtpHead: false };
  }
}

function shardFamily(path) {
  const split = basename(path).match(SPLIT_SHARD);
  if (!split) return [path];
  const [, prefix, countText, suffix] = split;
  const dir = resolve(path, "..");
  const siblings = readdirSync(dir).filter(name =>
    name.startsWith(`${prefix}-`) && name.endsWith(`-of-${countText}${suffix}`),
  );
  return siblings.length === Number(countText) ? siblings.sort().map(name => join(dir, name)) : [path];
}

export function factsFromGgufFamily(path) {
  const header = modelHeader(path);
  const facts = factsFromMeta(header.meta, path);
  if (!facts) return null;
  const shards = shardFamily(path);
  facts.sizeGB = familySizeGB(shards);
  const headers = shards.map(shardHeader);
  facts.diskBackedGB = headers.reduce((sum, { lazyBytes }) => sum + lazyBytes, 0) / GIB;
  facts.mtpHead = headers.some(({ mtpHead }) => mtpHead);
  return facts;
}

export function inspectCachedModel(model, cacheRoot) {
  const path = findCachedGguf(model, cacheRoot);
  if (!path) return null;
  try { return factsFromGgufFamily(path); } catch { return null; }
}
