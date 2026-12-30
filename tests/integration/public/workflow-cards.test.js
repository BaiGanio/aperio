import "#require-box";
import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

class Node {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.parent = null;
    this.className = "";
    this.attributes = {};
    this.value = "";
    this.own = "";
    const names = () => new Set(this.className.split(" ").filter(Boolean));
    const save = (set) => { this.className = [...set].join(" "); };
    this.classList = {
      add: (name) => save(names().add(name)),
      remove: (name) => { const set = names(); set.delete(name); save(set); },
      toggle: (name, on) => (on ? this.classList.add(name) : this.classList.remove(name)),
      contains: (name) => names().has(name),
    };
  }
  set textContent(text) { this.children = []; this.own = String(text); }
  get textContent() { return this.own + this.children.map((child) => child.textContent ?? child).join(""); }
  set innerHTML(_html) { throw new Error("the cards must not build HTML from text"); }
  append(...nodes) {
    for (const node of nodes) {
      if (node instanceof Node) node.parent = this;
      this.children.push(node);
    }
  }
  appendChild(node) { this.append(node); }
  remove() { this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  replaceWith(node) { this.parent?.children.splice(this.parent.children.indexOf(this), 1, node); node.parent = this.parent; }
  setAttribute(name, value) { this.attributes[name] = value; }
  all(name) { return this.children.filter((child) => child instanceof Node).flatMap((child) => [...(child.classList.contains(name) ? [child] : []), ...child.all(name)]); }
  querySelector(selector) { return this.all(selector.slice(1))[0] ?? null; }
}

const read = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const NOTES = ["write_file todo.md", "read_file todo.md", "write_file todo.md"];
const hostile = "write_file <img src=x onerror=alert(1)>";

let messages;
let sent;
let timers;
let handlers;
let app;

const dispatch = (type, fields = {}) => handlers[type]({ type, ...fields });
const one = (name) => messages.all(name)[0];
const submit = () => one("workflow-form").onsubmit({ preventDefault() {} });

beforeEach(() => {
  messages = new Node("div");
  sent = [];
  timers = [];
  handlers = {};
  app = vm.createContext({
    document: { createElement: (tag) => new Node(tag) },
    messagesEl: messages,
    t: (key, params) => (params ? `${key}:${Object.values(params).join()}` : key),
    onStreamEvent: (type, fn) => { handlers[type] = fn; },
    safeSend: (data) => sent.push(JSON.parse(data)),
    moveLiveIndicatorToBottom() {},
    scrollToBottom() {},
    setTimeout: (fn) => timers.push(fn),
    clearTimeout: (id) => { if (id) timers[id - 1] = null; },
  });
  vm.runInContext(read("public/scripts/streaming/events/workflow.js"), app);
});

describe("save card", () => {
  test("saves the name, the request and every step, then becomes one line", () => {
    dispatch("workflow_suggestion", { steps: NOTES, request: "Write todo.md" });
    assert.equal(one("workflow-name").value, "Write todo.md");
    one("workflow-name").value = " add-notes ";
    submit();
    assert.deepEqual(sent, [{ type: "save_workflow", title: "add-notes", request: "Write todo.md", steps: NOTES }]);
    submit();
    assert.equal(sent.length, 1, "a second click while saving sends nothing");
    dispatch("workflow_saved", { title: "add-notes", steps: NOTES });
    assert.equal(messages.children.length, 1);
    assert.equal(one("workflow-form"), undefined);
    assert.match(messages.textContent, /wf_savedadd-notes/);
  });

  test("a long request stays inside the limits of the server", async () => {
    const { parseClientFrame } = await import("../../../lib/emitters/handlers/ws/schema.js");
    dispatch("workflow_suggestion", { steps: NOTES, request: "word ".repeat(2000) });
    submit();
    assert.ok(sent[0].title.length <= 80);
    assert.equal(parseClientFrame(JSON.stringify(sent[0])).ok, true);
  });

  test("a failed save keeps the name and can be sent again", () => {
    dispatch("workflow_suggestion", { steps: NOTES, request: "r" });
    one("workflow-name").value = "add-notes";
    assert.equal(app.failWorkflowSave(), false, "nothing is being saved yet");
    submit();
    assert.equal(app.failWorkflowSave(), true);
    assert.equal(one("workflow-error").textContent, "wf_save_failed");
    assert.equal(one("workflow-name").value, "add-notes");
    submit();
    assert.equal(sent.length, 2);
  });

  test("no answer from the server ends in the failed state", () => {
    dispatch("workflow_suggestion", { steps: NOTES, request: "r" });
    submit();
    timers.filter(Boolean).forEach((fire) => fire());
    assert.equal(one("btn-primary").textContent, "wf_retry");
  });

  test("Not now removes the card, and a new suggestion replaces an unanswered one", () => {
    dispatch("workflow_suggestion", { steps: NOTES });
    dispatch("workflow_suggestion", { steps: NOTES });
    assert.equal(messages.children.length, 1);
    one("btn-ghost").onclick();
    assert.equal(messages.children.length, 0);
  });

  test("more than six steps are folded, and the saved frame still has them all", () => {
    const steps = Array.from({ length: 9 }, (_, i) => `write_file ${i}.md`);
    dispatch("workflow_suggestion", { steps, request: "r" });
    assert.equal(messages.all("workflow-step").filter((row) => !row.hidden).length, 6);
    one("workflow-more").onclick();
    assert.equal(messages.all("workflow-step").filter((row) => !row.hidden).length, 9);
    submit();
    assert.equal(sent[0].steps.length, 9);
  });

  test("a step that looks like HTML is shown as text", () => {
    dispatch("workflow_suggestion", { steps: [hostile], request: hostile });
    assert.equal(one("workflow-step-text").textContent, hostile);
  });
});

describe("follow card", () => {
  const states = () => messages.all("workflow-step").map((row) => ["done", "active"].find((name) => row.classList.contains(name)) ?? "waiting");

  test("steps fill in, and the end of the turn finishes the card", () => {
    dispatch("workflow_replay", { id: "w", title: "add-notes", steps: NOTES });
    assert.deepEqual(states(), ["active", "waiting", "waiting"]);
    dispatch("plan_step", { index: 0 });
    dispatch("plan_step", { index: 1 });
    dispatch("plan_drift", { index: 2, actualTool: "syntax_check" });
    assert.deepEqual(states(), ["done", "done", "active"]);
    assert.match(messages.textContent, /wf_drift:syntax_check/);
    dispatch("plan_step", { index: 2 });
    dispatch("turn_complete");
    assert.match(messages.textContent, /wf_followed/);
    assert.ok(one("workflow-replay").classList.contains("ok"));
  });

  test("a turn that stops early shows how far it came", () => {
    dispatch("workflow_replay", { id: "w", title: "add-notes", steps: NOTES });
    dispatch("plan_step", { index: 0 });
    dispatch("turn_complete");
    assert.equal(one("workflow-count").textContent, "1/3");
    assert.deepEqual(states(), ["done", "waiting", "waiting"]);
  });

  test("steps written by the model in plain words have no tool name", () => {
    dispatch("workflow_replay", { id: "w", title: "x", steps: ["Create the file", "read_file a.md"] });
    assert.deepEqual(messages.all("workflow-step-tool").map((node) => node.textContent), ["read_file"]);
  });

  test("plan events without a saved workflow show nothing", () => {
    dispatch("plan_step", { index: 0 });
    dispatch("plan_drift", { index: 0, actualTool: "x" });
    dispatch("turn_complete");
    assert.equal(messages.children.length, 0);
  });
});
