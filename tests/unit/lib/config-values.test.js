import "#require-box";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { CONFIG, isOn, configOn, configText, ON_WORDS, OFF_WORDS } from "../../../lib/config.js";
import { BOOLY } from "../../../lib/config-sync.js";
import { resolveProvider } from "../../../lib/providers/index.js";

const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
const SCAN_ROOTS = ["lib", "mcp", "db", "server.js"];
const RAW_READ_EXCEPTIONS = [
  { file: "lib/terminal.js", key: "DEBUG" },
];
const BOOLEAN_KEYS = CONFIG.filter((e) => e.type === "boolean").map((e) => e.key);
const MODEL_KEYS = ["ANTHROPIC_MODEL", "DEEPSEEK_MODEL", "GEMINI_MODEL", "CODEX_MODEL", "LLAMACPP_MODEL"];
const ENGINE_MODEL_READERS = new Set([
  "lib/helpers/startLlamaCpp.js",
  "lib/helpers/llamacpp/preset.js",
  "lib/server.js",
  "lib/server/setupRoutes.js",
  "lib/terminal.js",
  "mcp/tools/image.js",
]);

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
    .map((name) => jsFiles(path.posix.join(rel, name))));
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

  for (const key of BOOLEAN_KEYS) {
    test(`configOn: ${key}=1 turns it on, 0 turns it off`, () => {
      setEnv(key, "1");
      assert.equal(configOn(key), true);
      setEnv(key, " YES ");
      assert.equal(configOn(key), true);
      setEnv(key, "0");
      assert.equal(configOn(key), false);
    });
  }

  test("BOOLY is exactly the shared on-words and off-words", () => {
    assert.deepEqual([...BOOLY].sort(), [...ON_WORDS, ...OFF_WORDS].sort());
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

  for (const [value, expected] of [
    [undefined, 128_000],
    ["256000", 256_000],
    ["16384", 16_384],
    ["1000000", 1_000_000],
    ["128", 128_000],
    ["1000001", 128_000],
    ["lots", 128_000],
  ]) {
    test(`resolveProvider: DEEPSEEK_CTX=${value} gives a ${expected}-token window`, () => {
      setEnv("AI_PROVIDER", "deepseek");
      setEnv("DEEPSEEK_CTX", value);
      assert.equal(resolveProvider().contextWindow, expected);
    });
  }

  test("resolveProvider: DEEPSEEK_CTX leaves the other providers alone", () => {
    setEnv("DEEPSEEK_CTX", "256000");
    assert.equal(resolveProvider({ name: "gemini" }).contextWindow, 1_000_000);
    assert.equal(resolveProvider({ name: "codex" }).contextWindow, 200_000);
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

  test("no source outside the llama.cpp engine reads a provider model from process.env", async () => {
    const files = (await Promise.all(SCAN_ROOTS.map(jsFiles))).flat();
    const read = new RegExp(`process\\.env\\.(${MODEL_KEYS.join("|")})\\b(?!\\s*=[^=])`, "g");
    const found = [];
    for (const rel of files) {
      if (ENGINE_MODEL_READERS.has(rel)) continue;
      const src = await readFile(path.join(REPO, rel), "utf8");
      for (const m of src.matchAll(read)) found.push(`${rel}:${src.slice(0, m.index).split("\n").length} ${m[1]}`);
    }
    assert.deepEqual(found, [], "use providerModel(name) or modelTag() for provider models");
  });
});
