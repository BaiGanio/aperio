import { configNumber, configOn } from "../config.js";
import { PLAN_FORMAT } from "./planning-middleware.js";
import { splitRecallBlocks } from "./search-scopes.js";
import { recallBlockId } from "./user-turn.js";

const WORKFLOW_TITLE = /^\[WORKFLOW\]\s+(.+?)(?:\s+\[(?:similarity|confidence):[^\]]*\])*\s+\(importance:[^)]*\)\s*$/;

export function parseWorkflowRow(raw) {
  const block = splitRecallBlocks(raw)[0]?.trim();
  if (!block) return null;
  const title = block.split("\n")[0].match(WORKFLOW_TITLE)?.[1];
  const id = recallBlockId(block);
  return title && id ? { id, title, text: block } : null;
}

export async function findReplayWorkflow(callTool, query) {
  if (!configOn("APERIO_AUTO_RECALL") || !query.trim()) return null;
  const raw = await callTool("recall", {
    query,
    type: "workflow",
    limit: 1,
    search_mode: "semantic",
    min_score: configNumber("APERIO_RECALL_MIN_SCORE", { max: 1 }),
  });
  return typeof raw === "string" ? parseWorkflowRow(raw) : null;
}

export function buildReplayContext(workflow) {
  return [
    "SAVED WORKFLOW — this request may match a workflow you saved before:",
    workflow.text,
    `If it fits, start your reply with ${PLAN_FORMAT}, with steps that follow this workflow, then call the tools in that order. If it does not fit, ignore it.`,
  ].join("\n\n");
}
