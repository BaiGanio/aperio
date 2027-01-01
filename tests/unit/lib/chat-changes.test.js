import "#require-box";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../lib/config.js";
import { CHAT_KEYS, CHAT_PLACES, judgeEntry } from "../../../lib/settings-guide/chat-changes.js";
import { judgeTarget } from "../../../lib/settings-guide/guide.js";
import { SCREEN_PLACES } from "../../../lib/settings-guide/places.js";

const ALLOWED = [
  "AI_PROVIDER", "ANTHROPIC_MODEL", "APERIO_AUTO_RECALL", "APERIO_CODEGRAPH", "APERIO_DOCGRAPH", "CODEX_MODEL",
  "DEEPSEEK_MODEL", "DEFAULT_LOCALE", "GEMINI_MODEL", "LLAMACPP_MODEL", "LLAMACPP_THINKING",
];
const SAFETY_SECTIONS = ["login", "paths", "shell", "toolsafety", "privacy", "network", "hosting", "database", "postgres", "dbtools"];

let savedEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
  for (const { key } of CONFIG) delete process.env[key];
});
afterEach(() => { process.env = savedEnv; });

const judge = (target, terminal = false) => judgeTarget(target, { settings: {}, terminal });

describe("T-B1 what the chat may change", () => {
  test("every key in the registry is judged, and only the listed keys are allowed", () => {
    const allowed = CONFIG.filter(({ key }) => judge(key).allowed).map(({ key }) => key).sort();
    assert.deepEqual(allowed, ALLOWED);
    assert.deepEqual([...CHAT_KEYS].sort(), ALLOWED);
  });

  test("secrets, Tier-0 keys and safety settings are refused, also when somebody lists them", () => {
    const listed = new Set(CONFIG.map(({ key }) => key));
    for (const entry of CONFIG) {
      const never = entry.type === "secret" || entry.tier === 0 || SAFETY_SECTIONS.includes(entry.section);
      if (never) assert.equal(judgeEntry(entry, listed).allowed, false, entry.key);
    }
  });

  test("a new key with no entry in the list is refused", () => {
    const added = { key: "BRAND_NEW_SWITCH", section: "graph", type: "boolean", tier: 1 };
    assert.deepEqual(judgeEntry(added), { allowed: false, reason: "not-listed" });
  });

  test("a key in a new section is refused, also when somebody lists it", () => {
    const added = { key: "BRAND_NEW_SWITCH", section: "brand-new", type: "boolean", tier: 1 };
    assert.deepEqual(judgeEntry(added, new Set([added.key])), { allowed: false, reason: "not-listed" });
  });

  test("a refusal says why and where the setting is", () => {
    assert.deepEqual(
      ["DEEPSEEK_API_KEY", "APERIO_SANDBOX", "PORT", "LLAMACPP_CTX", "LLAMACPP_FETCH_TIMEOUT_MS"].map((key) => judge(key).reason),
      ["secret", "safety", "bootstrap", "not-listed", "not-listed"],
    );
    assert.equal(judge("DEEPSEEK_API_KEY").where, "Config → Provider & Models → Deepseek Api Key");
    for (const { key } of CONFIG) {
      const verdict = judge(key);
      if (!verdict.allowed) assert.ok(verdict.where && verdict.message, key);
    }
    assert.doesNotMatch(judge("DEEPSEEK_API_KEY", true).where, /Config →/);
  });

  test("the screen settings: text size and voice yes, folders and connections no", () => {
    const allowed = SCREEN_PLACES.filter(({ id }) => judge(id).allowed).map(({ id }) => id).sort();
    assert.deepEqual(allowed, ["language", "model", "show-thinking", "text-size", "voice"]);
    assert.deepEqual([...CHAT_PLACES].sort(), allowed);
    assert.equal(judge("allowed-folders").where, "Config → Allowed folders");
    for (const id of ["text-size", "voice", "show-thinking"]) assert.equal(judge(id, true).allowed, false);
  });

  test("an unknown name is refused and not guessed", () => {
    for (const target of ["DEEPSEEK_SUPER_KEY", "", null, "__proto__", "constructor", "ai_provider"]) {
      assert.equal(judge(target).allowed, false);
      assert.equal(judge(target).reason, "unknown");
    }
  });
});
