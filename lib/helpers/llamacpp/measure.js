import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import logger from "../logger.js";
import { freePort } from "../freePort.js";
import { findCachedGguf, hasCachedMmproj, hasCachedMtpDrafter } from "../ggufModelFacts.js";
import { writeSecureFile } from "../secureFile.js";
import { recordFootprint } from "./footprints.js";

const MIB_PER_GB = 1024;
const MEASURE_TIMEOUT_MS = 20_000;
const VERSION_TIMEOUT_MS = 5_000;
const LAZY_LINES_WAIT_MS = 200;
const MAX_LOG_CHARS = 2_000_000;
const MAX_SAVED = 50;
const ROUTER_ONLY_KEYS = new Set(["models-max"]);
const FLAGS_WITHOUT_VALUE = new Set(["jinja", "kv-unified"]);

const BLOCK_START = /memory breakdown \[MiB\]/;
const DEVICE_ROW = /breakdown_print: \|\s+- .*=\s*\(?\s*(?:\d+\s*=\s*)?(\d+)\s*\+\s*(\d+)\s*\+\s*(\d+)/;
const DRAFT_START = /memory data for the extra model/;
const DRAFT_FAILED = /failed to measure the memory of the extra model/;
const MMPROJ_SIZE = /memory usage of mmproj is ([\d.]+) MiB/;
const LAZY_TENSOR = /tensor (\S+) \(size = ([\d.]+) MiB\) lazy read enabled/;
const LOAD_START = /loading model tensors/;

export function parseMemoryReport(log) {
  const parts = { main: null, draft: null };
  const lazy = new Map();
  let target = "main";
  let block = null;
  let mmproj = 0;
  let draftUnknown = false;
  for (const line of log.split("\n")) {
    if (DRAFT_START.test(line)) target = "draft";
    if (DRAFT_FAILED.test(line)) {
      target = null;
      draftUnknown = true;
    }
    if (BLOCK_START.test(line)) {
      block = target && !parts[target] ? { model: 0, context: 0, compute: 0 } : null;
      if (block) parts[target] = block;
    }
    const row = block && line.match(DEVICE_ROW);
    if (row) {
      block.model += Number(row[1]);
      block.context += Number(row[2]);
      block.compute += Number(row[3]);
    }
    mmproj = Number(line.match(MMPROJ_SIZE)?.[1] ?? mmproj);
    const table = line.match(LAZY_TENSOR);
    if (table) lazy.set(table[1], Number(table[2]));
  }
  if (!parts.main?.model) return null;
  const onDisk = [...lazy.values()].reduce((sum, size) => sum + size, 0);
  const draft = parts.draft ? parts.draft.context + parts.draft.compute : 0;
  return { totalMiB: parts.main.model + parts.main.context + parts.main.compute - onDisk + draft + mmproj, draftUnknown };
}

export function presetSections(preset) {
  const sections = [];
  let current = null;
  for (const line of preset.split("\n")) {
    const name = line.match(/^\[(.+)\]$/)?.[1];
    if (name) sections.push(current = { name, settings: [] });
    const [, key, value] = line.match(/^([\w-]+) = (.*)$/) ?? [];
    if (key && current) current.settings.push([key, value]);
  }
  const shared = sections.find(({ name }) => name === "*")?.settings ?? [];
  return sections.filter(({ name }) => name !== "*").map(({ settings }) => {
    const all = Object.fromEntries([...shared, ...settings].filter(([key]) => !ROUTER_ONLY_KEYS.has(key)));
    return {
      model: all["hf-repo"],
      ctx: Number(all["ctx-size"]),
      args: Object.entries(all).flatMap(([key, value]) => FLAGS_WITHOUT_VALUE.has(key) ? [`--${key}`] : [`--${key}`, value]),
    };
  });
}

function askEngine(command, args, { port, timeoutMs, spawnEngine }) {
  return new Promise((resolve) => {
    let log = "";
    let settle = null;
    const child = spawnEngine(command, [...args, "--offline", "-lv", "4", "--host", "127.0.0.1", "--port", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
    const stop = () => child.kill("SIGKILL");
    process.once("exit", stop);
    const finish = () => {
      clearTimeout(limit);
      clearTimeout(settle);
      process.off("exit", stop);
      stop();
      resolve(parseMemoryReport(log));
    };
    const limit = setTimeout(finish, timeoutMs);
    const read = (chunk) => {
      log = (log + chunk).slice(0, MAX_LOG_CHARS);
      if (!settle && LOAD_START.test(log)) settle = setTimeout(finish, LAZY_LINES_WAIT_MS);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("error", finish);
    child.once("close", finish);
  });
}

function engineVersion(command) {
  return new Promise((resolve) => {
    execFile(command, ["--version"], { timeout: VERSION_TIMEOUT_MS }, (error, stdout, stderr) => resolve(error ? null : `${stdout}${stderr}`));
  });
}

function drafterMiB(report, model, cacheRoot) {
  const drafter = report.draftUnknown && hasCachedMtpDrafter(model, cacheRoot);
  return drafter ? statSync(drafter).size / MIB_PER_GB ** 2 : 0;
}

function fileStamp(path) {
  if (!path) return null;
  const { size, mtimeMs } = statSync(path);
  return [path, size, mtimeMs];
}

function measureKey(version, { model, args }, weights, cacheRoot) {
  const files = [weights, hasCachedMmproj(model, cacheRoot), hasCachedMtpDrafter(model, cacheRoot)].map(fileStamp);
  return createHash("sha256").update(JSON.stringify([version, args, files])).digest("hex");
}

function readSaved(path) {
  try {
    const saved = JSON.parse(readFileSync(path, "utf8"));
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

function save(path, saved) {
  try {
    writeSecureFile(path, JSON.stringify(Object.fromEntries(Object.entries(saved).slice(-MAX_SAVED))));
  } catch (error) {
    logger.warn(`🦙 Could not save the measured model memory: ${error.message}`);
  }
}

export async function measurePreset(preset, { cacheRoot, command, savePath, spawnEngine = spawn, readVersion = engineVersion, timeoutMs = MEASURE_TIMEOUT_MS }) {
  const cached = presetSections(preset)
    .map(section => ({ ...section, weights: section.model && findCachedGguf(section.model, cacheRoot) }))
    .filter(({ weights, ctx }) => weights && ctx > 0);
  if (!cached.length) return 0;
  const version = await readVersion(command);
  if (!version) return 0;
  const saved = readSaved(savePath);
  let known = 0;
  for (const section of cached) {
    const key = measureKey(version, section, section.weights, cacheRoot);
    if (!(saved[key] > 0)) {
      const report = await askEngine(command, section.args, { port: await freePort(), timeoutMs, spawnEngine });
      if (!report) {
        logger.info(`🦙 The engine gave no memory number for ${section.model} — Aperio uses its own estimate`);
        continue;
      }
      saved[key] = (report.totalMiB + drafterMiB(report, section.model, cacheRoot)) / MIB_PER_GB;
      save(savePath, saved);
      logger.info(`🦙 ${section.model} needs ${saved[key].toFixed(1)} GB with ${section.ctx} tokens (asked the engine)`);
    }
    recordFootprint(section.model, section.ctx, saved[key]);
    known++;
  }
  return known;
}
