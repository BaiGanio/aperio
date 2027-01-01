import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLIENT_TYPES } from "../../../lib/emitters/handlers/ws/schema.js";
import { collectModuleTools } from "../../../audit/scripts/registry-contract.js";
import { HOST_TOOL_PROFILES } from "../../../lib/agent/tool-profiles.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const scripts = (folder) => readdirSync(ROOT + folder, { recursive: true })
  .filter((name) => name.endsWith(".js")).map((name) => `${folder}/${name.replaceAll("\\", "/")}`);

test("T-B5 only the restart route can start a restart", () => {
  const callers = [...scripts("lib"), ...scripts("mcp")].filter((file) => /\brestartServer\b/.test(readFileSync(ROOT + file, "utf8")));
  assert.deepEqual(callers.sort(), ["lib/helpers/selfRestart.js", "lib/routes/api-restart.js"]);
});

test("T-B5 no tool and no chat message is a restart", async () => {
  const { moduleTools } = await collectModuleTools();
  const names = [...Object.values(moduleTools).flat(), ...Object.values(HOST_TOOL_PROFILES).flatMap((set) => [...set]), ...Object.keys(CLIENT_TYPES)];
  assert.ok(names.length > 80);
  assert.deepEqual(names.filter((name) => /restart|reboot|shutdown/i.test(name)), []);
});
