export const MEANINGFUL_WORKFLOW_TOOLS = new Set([
  "write_file", "edit_file", "append_file", "delete_file",
  "generate_xlsx", "generate_docx",
  "run_shell", "run_node_script", "run_python_script", "syntax_check", "office_convert",
  "wiki_write", "self_wiki_write",
  "db_execute", "import_data", "export_data",
  "create_github_issue", "update_github_issue", "record_issue_triage",
  "preprocess_image",
]);

const NOT_A_STEP = new Set(["recall", "self_recall", "remember", "self_remember", "load_skill", "tool_search", "read_artifact"]);

export function isMeaningfulWorkflowTool(name) {
  return MEANINGFUL_WORKFLOW_TOOLS.has(name);
}

export const isWorkflowStep = (name) => !NOT_A_STEP.has(name);

function stepLabel({ name, summary }) {
  const shortSummary = String(summary ?? "").replace(/\S*[\\/]([^\\/\s]+)/g, "$1").replace(/\s+/g, " ").trim();
  return shortSummary ? `${name} ${shortSummary}` : name;
}

export function buildWorkflowSuggestion(sequence, minimumCalls = 2, request = "") {
  if (!Array.isArray(sequence)) return null;
  const meaningful = sequence.filter(({ name }) => isMeaningfulWorkflowTool(name));
  if (meaningful.length < minimumCalls) return null;
  return {
    type: "workflow_suggestion",
    tools: meaningful.map(({ name, summary }) => ({ name, summary })),
    names: [...new Set(meaningful.map(({ name }) => name))],
    steps: sequence.filter(({ name }) => isWorkflowStep(name)).map(stepLabel),
    request,
  };
}

const STEPS_HEADER = "Steps:";
const STEP_LINE = /^\d+\. (([a-z][a-z0-9_]*)(?: .*)?)$/;

export function workflowMemoryContent({ request = "", steps = [] }) {
  return [
    ...(request.trim() ? [`Request: ${request.trim()}`] : []),
    STEPS_HEADER,
    ...steps.map((step, i) => `${i + 1}. ${step}`),
  ].join("\n");
}

export function readWorkflowSteps(text) {
  const list = text.split(`\n${STEPS_HEADER}\n`)[1] ?? "";
  const steps = [];
  for (const line of list.split("\n")) {
    if (!/^\d+\. /.test(line)) break;
    const [, purpose, tool] = line.match(STEP_LINE) ?? [];
    if (!tool) return [];
    steps.push({ tool, args: {}, purpose });
  }
  return steps;
}

export async function saveWorkflowMemory(callTool, { title, request, steps }) {
  return callTool("remember", {
    type: "workflow",
    title,
    content: workflowMemoryContent({ request, steps }),
    tags: ["workflow"],
    importance: 3,
  });
}
