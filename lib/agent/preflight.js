import { configOn } from "../../lib/config.js";
import { randomUUID } from "node:crypto";
import logger from "../helpers/logger.js";
import { generateEmbedding } from "../helpers/embeddings.js";
import { matchSkills, semanticRescue, parseSlashSkill } from "../workers/skills.js";
import { parseSearchScopes } from "./search-scopes.js";
import {
  SYNTHETIC_USER,
  isDocRepoInventoryIntent,
  isDocumentAggregationIntent,
} from "./tool-profiles.js";
import { attachTurnContext, recalledIdsIn } from "./user-turn.js";
import { formatSkillHint } from "./host-tools/load-skill.js";

// Bounds the auto doc_batch shortcut below (not buildCandidateManifest's own
// output) to the top-scored candidates. Covers every documented T-R5
// scenario (household-epic corpus tops out around 10 relevant docs for the
// broadest multi-category prompt) while keeping a weak model's very first
// turn from being flooded with the whole indexed corpus.
const AUTO_BATCH_CANDIDATE_CAP = 16;

function hasContent(raw) {
  return typeof raw === "string" && raw.trim() && !raw.includes("No memories") && raw !== "No result";
}

export async function runPreflight({
  messages, opts, provider, mcpTools, skillIndex,
  callTool, callToolHooked, setActiveSearchScopes,
  extractUserText, modelIsCapable, preExecutedTools, recallForTurn, skillHints = false,
}) {
  const lastUserText = () => {
    const lastUser = [...messages].reverse().find(m => m.role === "user" && !m[SYNTHETIC_USER]);
    return lastUser ? extractUserText(lastUser) : "";
  };
  const turnMessage = isFreshUserTurn(messages.at(-1)) ? messages.at(-1) : null;
  const turnContext = [...(opts.turnContext ?? [])];
  let recalledIds = [];

  if (!opts.noTools && modelIsCapable()) {
    const q = lastUserText();
    if (q) {
      try {
        const raw = await callTool("recall", { query: q, type: "preference", limit: 8 });
        if (hasContent(raw)) {
          const scopes = parseSearchScopes(raw);
          setActiveSearchScopes(scopes, q);
          const scopeHints = scopes.map(scope => `• "${scope.trigger}": search ${scope.path}`);
          if (scopeHints.length > 0) {
            turnContext.push([
              `SEARCH SCOPE PREFERENCES — You have stored preferences about where to search for certain topics. Respect them:`,
              ...scopeHints,
              `When calling grep_files (or similar search tools) with a query matching one of these triggers, restrict the search to the specified path.`,
            ].join("\n"));
            logger.info(`[agent] scope preferences active: ${scopeHints.map(s => s.split(":")[0]).join(", ")}`);
          }
        }
      } catch (err) {
        logger.warn(`[agent] scope preference check failed: ${err.message}`);
      }
    }
  }

  if (turnMessage && recallForTurn && !opts.noTools && modelIsCapable()) {
    try {
      const recalled = await recallForTurn(lastUserText(), recalledIdsIn(messages));
      if (recalled) {
        turnContext.push(recalled.block);
        recalledIds = recalled.ids;
      }
    } catch (err) {
      logger.warn(`[agent] auto-recall failed: ${err.message}`);
    }
  }

  if (skillHints && !opts.noTools && modelIsCapable()) {
    const hint = await suggestSkills(lastUserText(), skillIndex);
    if (hint) turnContext.push(hint);
  }

  if (!opts.noTools && modelIsCapable() && mcpTools.some(tool => tool.name === "doc_repos")) {
    if (isDocRepoInventoryIntent(lastUserText())) {
      const toolUseId = `auto_doc_repos_${randomUUID()}`;
      messages.push({
        role: "assistant",
        content: [{ type: "tool_use", id: toolUseId, name: "doc_repos", input: {} }],
      });
      const inventory = await callToolHooked("doc_repos", {});
      messages.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: toolUseId, content: inventory }],
        [SYNTHETIC_USER]: true,
      });
      preExecutedTools.add("doc_repos");
    }
  }

  if (!opts.noTools && modelIsCapable() && isDocumentAggregationIntent(lastUserText()) &&
      mcpTools.some(tool => tool.name === "doc_manifest") && mcpTools.some(tool => tool.name === "doc_batch")) {
    const query = lastUserText();
    const manifestId = `auto_doc_manifest_${randomUUID()}`;
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: manifestId, name: "doc_manifest", input: { query } }] });
    const manifestRaw = await callTool("doc_manifest", { query });
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: manifestId, content: manifestRaw }], [SYNTHETIC_USER]: true });
    preExecutedTools.add("doc_manifest");

    let manifest;
    try { manifest = JSON.parse(typeof manifestRaw === "string" ? manifestRaw : ""); } catch { manifest = null; }
    if (Array.isArray(manifest?.candidates) && manifest.candidates.length > 0) {
      const batchId = `auto_doc_batch_${randomUUID()}`;
      const forwarded = manifest.candidates.slice(0, AUTO_BATCH_CANDIDATE_CAP);
      const input = { candidates: forwarded };
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: batchId, name: "doc_batch", input }] });
      const batchRaw = await callToolHooked("doc_batch", input);
      const remaining = manifest.candidates.length - forwarded.length;
      const batchContent = remaining > 0
        ? `${String(batchRaw)}\n\n[doc_batch note: auto-read the top ${forwarded.length} of ${manifest.candidates.length} discovered candidates by relevance. ${remaining} more were found but not auto-read — call doc_manifest/doc_batch yourself if the answer still looks incomplete.]`
        : batchRaw;
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: batchId, content: batchContent }], [SYNTHETIC_USER]: true });
      preExecutedTools.add("doc_batch");
    }
  }

  attachTurnContext(turnMessage, turnContext, recalledIds);
  return { opts };
}

async function suggestSkills(raw, skillIndex) {
  const { forcedNames, cleanedText } = raw ? parseSlashSkill(raw, skillIndex) : { forcedNames: [], cleanedText: "" };
  if (!cleanedText) return "";
  const skip = new Set(forcedNames);
  const usable = skills => skills.filter(skill => !skip.has(skill.name) && skill.load !== "always");
  let suggested = usable(matchSkills(cleanedText, skillIndex, { limit: 3 }));
  if (!suggested.length && configOn("APERIO_SKILL_SEMANTIC")) {
    try {
      suggested = usable(await semanticRescue(cleanedText, skillIndex, { generateEmbedding }));
    } catch (err) {
      logger.warn(`[skills] semantic rescue failed: ${err.message}`);
    }
  }
  if (suggested.length) logger.info(`[skills] suggested: ${suggested.map(skill => skill.name).join(", ")}`);
  return formatSkillHint(suggested);
}

function isFreshUserTurn(message) {
  if (message?.role !== "user" || message[SYNTHETIC_USER]) return false;
  if (typeof message.content === "string") return true;
  return Array.isArray(message.content) && message.content.some(block => block?.type === "text");
}
