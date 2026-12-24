import { configNumber, configOn } from "../config.js";
import { PLAN_FORMAT } from "./planning-middleware.js";
import { splitRecallBlocks } from "./search-scopes.js";
import { recallBlockId } from "./user-turn.js";
import { readWorkflowSteps } from "./workflow-detection.js";

const WORKFLOW_TITLE = /^\[WORKFLOW\]\s+(.+?)(?:\s+\[(?:similarity|confidence):[^\]]*\])*\s+\(importance:[^)]*\)\s*$/;

export function parseWorkflowRow(raw) {
  const block = splitRecallBlocks(raw)[0]?.trim();
  if (!block) return null;
  const title = block.split("\n")[0].match(WORKFLOW_TITLE)?.[1];
  const id = recallBlockId(block);
  return title && id ? { id, title, text: block } : null;
}

function runnableSteps(text, toolNames) {
  const steps = readWorkflowSteps(text);
  return steps.every(({ tool }) => toolNames.has(tool)) ? steps : [];
}

export async function findReplayWorkflow(callTool, query, toolNames = new Set()) {
  if (!configOn("APERIO_AUTO_RECALL") || !query.trim()) return null;
  const raw = await callTool("recall", {
    query,
    type: "workflow",
    limit: 1,
    search_mode: "semantic",
    min_score: configNumber("APERIO_RECALL_MIN_SCORE", { max: 1 }),
  });
  const workflow = typeof raw === "string" ? parseWorkflowRow(raw) : null;
  return workflow && { ...workflow, steps: runnableSteps(workflow.text, toolNames) };
}

const FOLLOW_STEPS =
  "If it fits, call the tools in that order. Change a step only when this request needs it. If it does not fit, ignore it and do not mention it to the user.";

const FOLLOW_PROSE =
  `If it fits, start your reply with ${PLAN_FORMAT}, with steps that follow this workflow, then call the tools in that order. If it does not fit, ignore it and do not mention it to the user.`;

export function buildReplayContext(workflow) {
  return [
    "SAVED WORKFLOW — this request may match a workflow you saved before:",
    workflow.text,
    workflow.steps?.length ? FOLLOW_STEPS : FOLLOW_PROSE,
  ].join("\n\n");
}
