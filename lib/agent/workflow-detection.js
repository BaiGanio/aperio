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

function stepLabel({ name, summary }) {
  const shortSummary = String(summary ?? "").replace(/\S*\/([^/\s]+)/g, "$1").trim();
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
    steps: sequence.filter(({ name }) => !NOT_A_STEP.has(name)).map(stepLabel),
    request,
  };
}

export function workflowMemoryContent({ request = "", steps = [] }) {
  return [
    ...(request.trim() ? [`Request: ${request.trim()}`] : []),
    "Steps:",
    ...steps.map((step, i) => `${i + 1}. ${step}`),
  ].join("\n");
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
