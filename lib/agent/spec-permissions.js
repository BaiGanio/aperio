import { dirname } from "node:path";
import { isUnder } from "../routes/paths.js";
import { LOAD_SKILL_NAME } from "./host-tools/load-skill.js";
import { TOOL_SEARCH_NAME } from "./host-tools/tool-search.js";
import { createPermissionPolicyFromAgentSpec, evaluatePermission } from "../security/agentPermissions.js";
import { SANDBOX_ASK_TOOLS } from "../helpers/sandboxAsk.js";

const PATH_ARGS = Object.freeze({
  read_file: { path: "read" },
  grep_files: { path: "read" },
  scan_project: { path: "read" },
  read_docx: { path: "read" },
  read_image: { path: "read" },
  preprocess_image: { path: "read" },
  describe_image: { path: "read" },
  syntax_check: { path: "read" },
  index_folder: { path: "read" },
  import_data: { input_path: "read" },
  office_convert: { input: "read", output: "write" },
  write_file: { path: "write" },
  edit_file: { path: "write" },
  append_file: { path: "write" },
  delete_file: { path: "write" },
  export_data: { output_path: "write" },
});

const DEFAULT_WRITE_PATH = Object.freeze({
  office_convert: ({ input }) => (input ? dirname(input) : null),
  export_data: () => null,
});

const HARMLESS_TOOLS = new Set([LOAD_SKILL_NAME, TOOL_SEARCH_NAME, "generate_xlsx", "generate_docx", "db_normalize_amount"]);

const PROVIDERS_WITH_OWN_TOOLS = new Set(["codex"]);

export function assertSpecCanBeEnforced(providerName) {
  if (PROVIDERS_WITH_OWN_TOOLS.has(providerName)) {
    throw new Error(`An agent with limits cannot use the "${providerName}" provider: its own tools skip the spec checks.`);
  }
}

const USER_READ = Object.freeze(["user", "read"]);
const USER_WRITE = Object.freeze(["user", "write"]);
const SELF_READ = Object.freeze(["self", "read"]);
const SELF_WRITE = Object.freeze(["self", "write"]);

const MEMORY_TOOLS = Object.freeze({
  recall: USER_READ,
  export_data: USER_READ,
  remember: USER_WRITE,
  propose_memory: USER_WRITE,
  update_memory: USER_WRITE,
  forget: USER_WRITE,
  backfill_embeddings: USER_WRITE,
  deduplicate_memories: USER_WRITE,
  import_data: USER_WRITE,
  self_recall: SELF_READ,
  self_wiki_get: SELF_READ,
  self_remember: SELF_WRITE,
  self_update: SELF_WRITE,
  self_forget: SELF_WRITE,
  self_wiki_write: SELF_WRITE,
});

function denied(name, what) {
  return `❌ Permission denied (${name}): ${what} is outside this agent's spec.`;
}

const isKnown = (name) => Object.hasOwn(PATH_ARGS, name) || Object.hasOwn(MEMORY_TOOLS, name) || HARMLESS_TOOLS.has(name);

export function createSpecPermissionGuard(spec, enforce = true) {
  const { filesystem, memory } = enforce === true ? { filesystem: true, memory: true } : enforce;
  const policy = createPermissionPolicyFromAgentSpec(spec);
  const roots = { read: spec.filesystem.read, write: spec.filesystem.write };

  return async function checkSpecPermission(name, args = {}) {
    if (SANDBOX_ASK_TOOLS.has(name)) return denied(name, "running programs");
    if (!isKnown(name) && !spec.toolAllowlist?.includes(name)) return denied(name, "this tool");
    const scope = memory && MEMORY_TOOLS[name];
    if (scope && !evaluatePermission(policy, { capability: "memory", action: scope[1], resource: scope[0] }).allowed) {
      return denied(name, `${scope[1]} access to the "${scope[0]}" memory scope`);
    }
    if (!filesystem) return null;
    for (const [key, access] of Object.entries(PATH_ARGS[name] ?? {})) {
      const given = args?.[key];
      const useDefault = !given && access === "write" && Object.hasOwn(DEFAULT_WRITE_PATH, name);
      const value = useDefault ? DEFAULT_WRITE_PATH[name](args ?? {}) : given;
      if (useDefault && !value) return denied(name, "the default output path");
      if (typeof value !== "string" || !value) continue;
      if (!await isUnder(value, roots[access])) return denied(name, `${access} access to ${value}`);
    }
    return null;
  };
}
