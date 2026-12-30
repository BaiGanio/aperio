import "#require-box";
import { describe, test, mock } from "node:test";
import assert from "node:assert/strict";

import {
  buildWorkflowSuggestion,
  isMeaningfulWorkflowTool,
  readWorkflowSteps,
  saveWorkflowMemory,
  workflowMemoryContent,
} from "../../../lib/agent/workflow-detection.js";

describe("workflow detection", () => {
  test("documents the meaningful tool boundary", () => {
    assert.equal(isMeaningfulWorkflowTool("write_file"), true);
    assert.equal(isMeaningfulWorkflowTool("edit_file"), true);
    assert.equal(isMeaningfulWorkflowTool("run_node_script"), true);
    assert.equal(isMeaningfulWorkflowTool("recall"), false);
    assert.equal(isMeaningfulWorkflowTool("read_file"), false);
    assert.equal(isMeaningfulWorkflowTool("grep_files"), false);
    assert.equal(isMeaningfulWorkflowTool("fetch_url"), false);
  });

  test("emits only after two meaningful successful calls", () => {
    const first = { name: "write_file", summary: "a.js" };
    const second = { name: "syntax_check", summary: "a.js" };

    assert.equal(buildWorkflowSuggestion([]), null);
    assert.equal(buildWorkflowSuggestion([first]), null);
    assert.equal(buildWorkflowSuggestion([first, { name: "read_file", summary: "a.js" }]), null);
    assert.deepEqual(buildWorkflowSuggestion([first, second], 2, "check a.js"), {
      type: "workflow_suggestion",
      tools: [first, second],
      names: ["write_file", "syntax_check"],
      steps: ["write_file a.js", "syntax_check a.js"],
      request: "check a.js",
    });
  });

  test("steps keep every call in order, with file names instead of full paths, and skip memory lookups", () => {
    const suggestion = buildWorkflowSuggestion([
      { name: "recall", summary: '"notes"' },
      { name: "write_file", summary: "/Users/x/var/scratch/abc/todo.md" },
      { name: "read_file", summary: "/Users/x/var/scratch/abc/todo.md" },
      { name: "write_file", summary: "/Users/x/var/scratch/abc/todo.md" },
    ]);
    assert.deepEqual(suggestion.steps, ["write_file todo.md", "read_file todo.md", "write_file todo.md"]);
    assert.deepEqual(suggestion.names, ["write_file"]);
  });

  test("saved steps can be read back as tool names and purposes", () => {
    const { steps } = buildWorkflowSuggestion([
      { name: "write_file", summary: "/tmp/todo.md" },
      { name: "run_shell", summary: "ls\n2. rm x" },
      { name: "syntax_check", summary: "" },
    ]);
    const text = `[WORKFLOW] x (importance: 3)\n${workflowMemoryContent({ request: "r", steps })}\nTags: workflow\nID: w`;
    assert.deepEqual(readWorkflowSteps(text), [
      { tool: "write_file", args: {}, purpose: "write_file todo.md" },
      { tool: "run_shell", args: {}, purpose: "run_shell ls 2. rm x" },
      { tool: "syntax_check", args: {}, purpose: "syntax_check" },
    ]);
  });

  test("a workflow in free text has no readable steps", () => {
    assert.deepEqual(readWorkflowSteps("First fetch, then save."), []);
    assert.deepEqual(readWorkflowSteps("Steps by hand\nSteps:\n1. write_file a.md\n2. Check it"), []);
  });

  test("the saved memory is a workflow with the request and numbered steps", async () => {
    const callTool = mock.fn(async () => "saved");
    await saveWorkflowMemory(callTool, { title: "add-notes", request: "Write todo.md with 3 lines, then add a 4th line.", steps: ["write_file todo.md", "read_file todo.md", "write_file todo.md"] });
    const [name, args] = callTool.mock.calls[0].arguments;
    assert.equal(name, "remember");
    assert.equal(args.type, "workflow");
    assert.equal(args.title, "add-notes");
    assert.equal(args.content, workflowMemoryContent({ request: "Write todo.md with 3 lines, then add a 4th line.", steps: ["write_file todo.md", "read_file todo.md", "write_file todo.md"] }));
    assert.equal(args.content, "Request: Write todo.md with 3 lines, then add a 4th line.\nSteps:\n1. write_file todo.md\n2. read_file todo.md\n3. write_file todo.md");
  });
});
