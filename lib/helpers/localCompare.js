import { SLOW_GEN_TPS } from "../providers/index.js";

export const GIB = 1024 ** 3;
const KEEP_FREE_GB = 6;
const SWAP_NOTICE_GB = 1;

export function parseContextSize(text) {
  const [, digits, unit] = String(text).trim().match(/^(\d+)([KM]?)$/i) ?? [];
  const size = Number(digits) * ({ K: 1024, M: 1024 ** 2 }[unit?.toUpperCase()] ?? 1);
  if (!(size > 0)) throw new Error(`"${text}" is not a context size. Use for example 128K, 256K or 1M`);
  return size;
}

export function contextLabel(size) {
  if (size % 1024 ** 2 === 0) return `${size / 1024 ** 2}M`;
  return size % 1024 === 0 ? `${size / 1024}K` : String(size);
}

export function parseCompareArgs(args, defaults) {
  const at = args.indexOf("--ctx");
  const sizes = at < 0 ? defaults.sizes : String(args[at + 1] ?? "").split(",");
  const models = args.filter((arg, index) => at < 0 || (index !== at && index !== at + 1));
  return { models: models.length ? models : defaults.models, sizes: sizes.map(parseContextSize) };
}

export function fitsOnMachine({ engineGB, totalGB, swapGB = 0, writeTps = SLOW_GEN_TPS, stopped = null }) {
  if (stopped || engineGB > totalGB) return "no";
  if (writeTps < SLOW_GEN_TPS) return "too slow";
  if (swapGB >= SWAP_NOTICE_GB || totalGB - engineGB < KEEP_FREE_GB) return "tight";
  return "fits";
}

const fixed = (value, unit) => (Number.isFinite(value) ? `${value.toFixed(1)} ${unit}` : "–");

export function formatComparison(rows, machine) {
  const head = ["Model", "Context", "Memory (engine)", "Real memory", "Extra swap", "Load", "Reading", "Writing", "On this machine"];
  const lines = rows.map((row) => [
    row.model, contextLabel(row.ctx), fixed(row.engineGB, "GB"), fixed(row.realGB, "GB"), fixed(row.swapGB, "GB"), fixed(row.loadSeconds, "s"),
    fixed(row.readTps, "tok/s"), fixed(row.writeTps, "tok/s"), row.stopped ? `${row.fit}: ${row.stopped}` : row.fit,
  ]);
  return [machine, "", ...[head, head.map(() => "---"), ...lines].map((cells) => `| ${cells.join(" | ")} |`)].join("\n");
}
