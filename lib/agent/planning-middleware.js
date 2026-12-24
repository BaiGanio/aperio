import { findPlanBlock } from "./plan-block.js";
import { isWorkflowStep } from "./workflow-detection.js";

export const PLANNING_CONTEXT_MIDDLEWARE_NAME = "agent-planning";
export const PLANNING_TOOL_MIDDLEWARE_NAME = "agent-planning-drift";

const CALLS_THAT_PROVE_REPLAY = 2;

export const PLAN_FORMAT =
  "a single line starting with `APERIO_PLAN:` followed by JSON " +
  'matching { "steps": [{ "tool": "<tool_name>", "args": {}, "purpose": "<short reason>" }], ' +
  '"parallel": [[<step_index>, ...]] }';

const PLAN_REQUEST_INSTRUCTION =
  "Optional: for a multi-step task, you may begin your response with a machine-readable plan " +
  `before calling any tools. Format: ${PLAN_FORMAT}. Only name tools that are actually available to you. ` +
  "This is optional — you may also proceed directly with tool calls without a plan.";

export function createPlanningState({ requestPlans = true } = {}) {
  return {
    requestPlans,
    workflow: null,
    workflowCalls: 0,
    planFromWorkflow: false,
    plan: null,
    invalid: false,
    currentStepIndex: 0,
    processedMessageCount: 0,
    pendingDrift: null,
  };
}

export function planningActive(state) {
  return Boolean(state && (state.requestPlans || state.workflow));
}

export function repeatedSavedWorkflow(state, calls) {
  if (!state.workflow || !state.plan) return false;
  const done = calls.map(({ name }) => name).filter(isWorkflowStep);
  const saved = state.plan.steps.map(({ tool }) => tool);
  return done.length === saved.length && done.every((tool, i) => tool === saved[i]);
}

function extractPlanMarker(messages, fromIndex) {
  for (let i = fromIndex; i < messages.length; i++) {
    const message = messages[i];
    if (message?.role !== "assistant") continue;
    const blocks = typeof message.content === "string"
      ? [message.content]
      : Array.isArray(message.content)
        ? message.content.filter(b => b?.type === "text").map(b => b.text)
        : [];
    for (const text of blocks) {
      const block = findPlanBlock(text);
      if (block) return { raw: block.json ?? "", index: i };
    }
  }
  return null;
}

function toolsCalledSince(messages, index) {
  return messages.slice(index)
    .filter(m => m?.role === "assistant" && Array.isArray(m.content))
    .flatMap(m => m.content.filter(b => b?.type === "tool_use").map(b => b.name));
}

function stepsAlreadyDone(steps, called) {
  let done = 0;
  while (done < called.length && done < steps.length && called[done] === steps[done].tool) done++;
  return done;
}

function parsePlan(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || !Array.isArray(parsed.steps) || parsed.steps.length === 0) return null;
  const steps = parsed.steps.map(step => ({
    tool: typeof step?.tool === "string" ? step.tool : "",
    args: step?.args && typeof step.args === "object" ? step.args : {},
    purpose: typeof step?.purpose === "string" ? step.purpose : "",
  }));
  const parallel = Array.isArray(parsed.parallel) ? parsed.parallel : [];
  return { steps, parallel };
}

function announcePlan({ state, emitter, logger }, plan) {
  const { workflow } = state;
  state.plan = plan;
  emitter.send({
    type: "plan_created",
    valid: true,
    steps: plan.steps.map(({ tool, purpose }) => ({ tool, purpose })),
    parallel: plan.parallel,
    ...(workflow ? { workflowId: workflow.id } : {}),
  });
  if (!workflow) return;
  logger.debug(`[agent-planning] replaying workflow "${workflow.title}" (${workflow.id})`);
  emitter.send({
    type: "workflow_replay",
    id: workflow.id,
    title: workflow.title,
    steps: plan.steps.map(({ tool, purpose }) => purpose || tool),
  });
}

function followsWorkflow(state, toolName) {
  const steps = state.workflow?.steps ?? [];
  if (state.workflowCalls === null || !steps.length || !isWorkflowStep(toolName)) return false;
  if (steps[state.workflowCalls]?.tool !== toolName) {
    state.workflowCalls = null;
    return false;
  }
  state.workflowCalls++;
  return state.workflowCalls === Math.min(CALLS_THAT_PROVE_REPLAY, steps.length);
}

function adoptWorkflow(context) {
  const { state, emitter } = context;
  const { steps } = state.workflow;
  announcePlan(context, { steps, parallel: [] });
  state.planFromWorkflow = true;
  for (; state.currentStepIndex < state.workflowCalls; state.currentStepIndex++) {
    emitter.send({ type: "plan_step", index: state.currentStepIndex, tool: steps[state.currentStepIndex].tool, status: "on-track" });
  }
}

export function createPlanningContextMiddleware({ state, emitter, logger, getToolNames }) {
  return {
    name: PLANNING_CONTEXT_MIDDLEWARE_NAME,
    afterModel(request) {
      if (!state.pendingDrift) return undefined;
      const reflection = state.pendingDrift;
      state.pendingDrift = null;
      return { update: { tailAppend: [...(request.tailAppend ?? []), reflection] } };
    },
    beforeModel(request) {
      if (!planningActive(state)) return undefined;
      const messages = request.messages ?? [];
      let update = null;

      if (state.requestPlans && state.plan === null && !state.invalid) {
        update = { promptParts: [...request.promptParts, PLAN_REQUEST_INSTRUCTION] };
      }

      if (state.processedMessageCount < messages.length) {
        const found = extractPlanMarker(messages, state.processedMessageCount);
        state.processedMessageCount = messages.length;
        if (found !== null && !state.planFromWorkflow) {
          const parsed = parsePlan(found.raw);
          if (parsed) {
            const known = getToolNames();
            const invalidTools = [...new Set(parsed.steps.map(s => s.tool).filter(tool => !known.has(tool)))];
            if (invalidTools.length > 0) {
              state.invalid = true;
              logger.warn(`[agent-planning] plan referenced unknown tool(s): ${invalidTools.join(", ")}`);
              emitter.send({
                type: "plan_created",
                valid: false,
                invalidTools,
                steps: parsed.steps.map(s => s.tool),
              });
              update = {
                ...(update ?? {}),
                tailAppend: [
                  ...(update?.tailAppend ?? request.tailAppend ?? []),
                  `⚠️ Your plan referenced unknown tool(s): ${invalidTools.join(", ")}. ` +
                  "These tools do not exist — ignore that plan and proceed using only the tools actually available to you.",
                ],
              };
            } else {
              state.currentStepIndex = stepsAlreadyDone(parsed.steps, toolsCalledSince(messages, found.index));
              announcePlan({ state, emitter, logger }, parsed);
            }
          }
        }
      }

      return update ? { update } : undefined;
    },
  };
}

export function createPlanningToolMiddleware({ state, emitter, logger }) {
  return {
    name: PLANNING_TOOL_MIDDLEWARE_NAME,
    afterTool(request) {
      if (!state.plan) {
        if (followsWorkflow(state, request.name)) adoptWorkflow({ state, emitter, logger });
        return undefined;
      }
      if (state.planFromWorkflow && !isWorkflowStep(request.name)) return undefined;
      const expected = state.plan.steps[state.currentStepIndex];
      if (!expected) return undefined;

      if (expected.tool === request.name) {
        emitter.send({ type: "plan_step", index: state.currentStepIndex, tool: request.name, status: "on-track" });
        state.currentStepIndex++;
        return undefined;
      }

      logger.debug(`[agent-planning] drift at step ${state.currentStepIndex}: expected "${expected.tool}", got "${request.name}"`);
      emitter.send({
        type: "plan_drift",
        index: state.currentStepIndex,
        expectedTool: expected.tool,
        actualTool: request.name,
      });
      state.pendingDrift =
        `⚠️ Plan drift: step ${state.currentStepIndex + 1} of your plan expected tool "${expected.tool}" ` +
        `but you called "${request.name}". Continue if this was intentional, or return to the plan.`;
      return undefined;
    },
  };
}

