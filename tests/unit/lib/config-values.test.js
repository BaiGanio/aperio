import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { CONFIG, isOn, configOn, configText } from "../../../lib/config.js";
import { resolveProvider } from "../../../lib/providers/index.js";

const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
const SCAN_ROOTS = ["lib", "mcp", "db", "server.js"];
const RAW_READ_EXCEPTIONS = [
  { file: "lib/terminal.js", key: "DEBUG" },
  { file: "mcp/index.js", key: "APERIO_PROVIDER_LOCAL" },
];
const BOOLEAN_KEYS = CONFIG.filter((e) => e.type === "boolean").map((e) => e.key);

const saved = new Map();
function setEnv(key, value) {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
});

async function jsFiles(rel) {
  const abs = path.join(REPO, rel);
  const info = await stat(abs).catch(() => null);
  if (!info) return [];
  if (info.isFile()) return rel.endsWith(".js") ? [rel] : [];
  const nested = await Promise.all((await readdir(abs))
    .filter((name) => name !== "node_modules")
    .map((name) => jsFiles(path.join(rel, name))));
  return nested.flat();
}

describe("config values", () => {
  test("isOn: every on-word turns a flag on", () => {
    for (const v of ["1", "true", "on", "yes", " ON ", "True"]) assert.equal(isOn(v), true, v);
    for (const v of ["0", "false", "off", "no", "", undefined, null, "enabled"]) assert.equal(isOn(v), false, String(v));
  });

  test("configOn: 1, true, on and yes all turn a boolean key on", () => {
    for (const v of ["1", "true", "on", "yes"]) {
      setEnv("APERIO_AGENT_PLANNING", v);
      assert.equal(configOn("APERIO_AGENT_PLANNING"), true, v);
    }
    setEnv("APERIO_AGENT_PLANNING", "off");
    assert.equal(configOn("APERIO_AGENT_PLANNING"), false);
  });

  test("configOn: an unset key uses the registry default", () => {
    setEnv("APERIO_AUTO_RECALL", undefined);
    assert.equal(configOn("APERIO_AUTO_RECALL"), true);
    setEnv("APERIO_AGENT_JOBS", undefined);
    assert.equal(configOn("APERIO_AGENT_JOBS"), false);
  });

  test("configText: an unset or blank key uses the registry default", () => {
    setEnv("DEEPSEEK_MODEL", undefined);
    assert.equal(configText("DEEPSEEK_MODEL"), "deepseek-v4-flash");
    setEnv("DEEPSEEK_MODEL", "  ");
    assert.equal(configText("DEEPSEEK_MODEL"), "deepseek-v4-flash");
    setEnv("DEEPSEEK_MODEL", " deepseek-v4-pro ");
    assert.equal(configText("DEEPSEEK_MODEL"), "deepseek-v4-pro");
  });

  test("configText: an unknown key is a named config error", () => {
    assert.throws(() => configText("NOT_A_REGISTRY_KEY"), /NOT_A_REGISTRY_KEY/);
  });

  test("resolveProvider: deepseek with no DEEPSEEK_MODEL gets the registry default", () => {
    setEnv("AI_PROVIDER", "deepseek");
    setEnv("DEEPSEEK_MODEL", undefined);
    assert.equal(resolveProvider().model, "deepseek-v4-flash");
    setEnv("DEEPSEEK_MODEL", "");
    assert.equal(resolveProvider().model, "deepseek-v4-flash");
  });

  test("resolveProvider: cloud models default from the registry", () => {
    for (const [name, key] of [["anthropic", "ANTHROPIC_MODEL"], ["gemini", "GEMINI_MODEL"], ["codex", "CODEX_MODEL"]]) {
      setEnv("AI_PROVIDER", name);
      setEnv(key, undefined);
      const expected = CONFIG.find((e) => e.key === key).default;
      assert.equal(resolveProvider().model, expected, name);
    }
  });

  test("no source reads a boolean key from process.env by hand", async () => {
    const files = (await Promise.all(SCAN_ROOTS.map(jsFiles))).flat();
    const found = [];
    for (const rel of files) {
      const src = await readFile(path.join(REPO, rel), "utf8");
      for (const key of BOOLEAN_KEYS) {
        const read = new RegExp(`process\\.env\\.${key}\\b(?!\\s*=[^=])`, "g");
        for (const m of src.matchAll(read)) {
          if (RAW_READ_EXCEPTIONS.some((e) => e.file === rel && e.key === key)) continue;
          found.push(`${rel}:${src.slice(0, m.index).split("\n").length} ${key}`);
        }
      }
    }
    assert.deepEqual(found, [], "use configOn(key) for boolean keys");
  });
});
