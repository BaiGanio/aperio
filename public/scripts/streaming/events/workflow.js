const WORKFLOW_VISIBLE_STEPS = 6;
const WORKFLOW_TITLE_MAX = 80;
const WORKFLOW_REQUEST_MAX = 4000;
const WORKFLOW_SAVE_TIMEOUT_MS = 20_000;
const WORKFLOW_TOOL_NAME = /^[a-z0-9]+(?:_[a-z0-9]+)+$/;

let _workflowSave = null;
let _workflowReplay = null;

function workflowNode(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function workflowStepText(step) {
  const text = workflowNode("span", "workflow-step-text");
  const [first, ...rest] = String(step).split(" ");
  if (!WORKFLOW_TOOL_NAME.test(first)) {
    text.textContent = step;
    return text;
  }
  text.append(workflowNode("span", "workflow-step-tool", first), rest.length ? ` ${rest.join(" ")}` : "");
  return text;
}

function workflowStepList(steps) {
  const list = workflowNode("ol", "workflow-steps");
  const rows = steps.map((step, i) => {
    const row = workflowNode("li", "workflow-step");
    row.append(workflowNode("span", "workflow-step-num", String(i + 1)), workflowStepText(step));
    row.hidden = i >= WORKFLOW_VISIBLE_STEPS;
    return row;
  });
  list.append(...rows);
  if (steps.length <= WORKFLOW_VISIBLE_STEPS) return [list];
  const more = workflowNode("button", "workflow-more", t("wf_show_all", { n: steps.length }));
  more.type = "button";
  more.onclick = () => {
    for (const row of rows) row.hidden = false;
    more.remove();
  };
  return [list, more];
}

function workflowLine(state, title, name, tag = "div") {
  const line = workflowNode("div", `tool-card ${state} workflow-line`);
  const head = workflowNode(tag, "tool-card-head");
  const titleNode = workflowNode("span", "tool-card-name", title);
  head.append(workflowNode("span", "tool-card-dot"), titleNode, workflowNode("span", "tool-card-arg", name));
  return { line, head, titleNode };
}

function workflowCard(...children) {
  const card = workflowNode("div", "workflow-card");
  card.append(...children);
  return card;
}

function showWorkflowCard(card) {
  messagesEl.appendChild(card);
  moveLiveIndicatorToBottom();
  scrollToBottom();
}

function workflowSavedCard(name, steps) {
  const { line, head } = workflowLine("ok", t("wf_saved"), name, "summary");
  const details = workflowNode("details");
  details.append(head, workflowNode("div", "workflow-note", t("wf_hint")), ...workflowStepList(steps));
  line.append(details);
  const card = workflowCard(line);
  card.setAttribute("role", "status");
  return card;
}

function suggestedWorkflowName(request) {
  const line = String(request ?? "").trim().split("\n")[0].trim();
  if (line.length <= WORKFLOW_TITLE_MAX) return line;
  return line.slice(0, WORKFLOW_TITLE_MAX).replace(/\s+\S*$/, "");
}

function createWorkflowSave({ steps, request = "" }) {
  const box = workflowNode("div", "memory-suggestion workflow-save");
  const form = workflowNode("form", "workflow-form");
  const label = workflowNode("label", "workflow-label");
  const input = workflowNode("input", "workflow-name");
  const save = workflowNode("button", "btn btn-primary");
  const skip = workflowNode("button", "btn btn-ghost", t("wf_not_now"));
  const error = workflowNode("div", "workflow-error");
  const card = workflowCard(box);
  const saving = { card, state: "asking", timer: null };

  input.maxLength = WORKFLOW_TITLE_MAX;
  input.value = suggestedWorkflowName(request);
  input.autocomplete = "off";
  save.type = "submit";
  skip.type = "button";
  error.setAttribute("role", "alert");
  label.append(workflowNode("span", "", t("skills_panel_field_name")), input);

  const saveLabels = { asking: "skills_panel_save", saving: "paths_applying", failed: "wf_retry" };
  saving.show = (state) => {
    saving.state = state;
    clearTimeout(saving.timer);
    const busy = state === "saving";
    save.textContent = t(saveLabels[state]);
    save.disabled = busy || !input.value.trim();
    skip.disabled = busy;
    input.readOnly = busy;
    error.textContent = state === "failed" ? t("wf_save_failed") : "";
  };
  input.oninput = () => { save.disabled = !input.value.trim(); };
  form.onsubmit = (event) => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title || saving.state === "saving") return;
    _workflowSave = saving;
    saving.show("saving");
    saving.timer = setTimeout(() => saving.show("failed"), WORKFLOW_SAVE_TIMEOUT_MS);
    safeSend(JSON.stringify({ type: "save_workflow", title, request: String(request).slice(0, WORKFLOW_REQUEST_MAX), steps }));
  };
  skip.onclick = () => {
    card.remove();
    if (_workflowSave === saving) _workflowSave = null;
  };

  form.append(label, save, skip, error);
  box.append(
    workflowNode("div", "memory-suggestion-title", t("wf_ask")),
    workflowNode("div", "workflow-hint", t("wf_hint")),
    ...workflowStepList(steps),
    form,
  );
  saving.show("asking");
  return saving;
}

function failWorkflowSave() {
  if (_workflowSave?.state !== "saving") return false;
  _workflowSave.show("failed");
  return true;
}

function createWorkflowReplay({ title, steps }) {
  const { line, head, titleNode } = workflowLine("pending", t("wf_following"), title);
  const list = workflowNode("ol", "workflow-steps");
  const count = workflowNode("span", "workflow-count");
  const rows = steps.map((step) => {
    const row = workflowNode("li", "workflow-step");
    row.append(workflowNode("span", "tool-card-dot"), workflowStepText(step));
    return row;
  });
  line.classList.add("workflow-replay");
  head.append(count);
  list.append(...rows);
  line.append(head, list);
  const card = workflowCard(line);
  let done = 0;

  const advanceTo = (next) => {
    done = Math.min(Math.max(done, next), rows.length);
    rows.forEach((row, i) => {
      row.classList.toggle("done", i < done);
      row.classList.toggle("active", i === done);
    });
  };
  advanceTo(0);

  return {
    card,
    advanceTo,
    drift(index, tool) {
      rows[index]?.querySelector(".workflow-step-text")
        .append(workflowNode("span", "workflow-drift", t("wf_drift", { tool })));
    },
    end() {
      const complete = done === rows.length;
      for (const row of rows) row.classList.remove("active");
      line.classList.remove("pending");
      line.classList.add(complete ? "ok" : "ended");
      if (complete) titleNode.textContent = t("wf_followed");
      else count.textContent = `${done}/${rows.length}`;
      card.setAttribute("role", "status");
    },
  };
}

function endWorkflowReplay() {
  _workflowReplay?.end();
  _workflowReplay = null;
}

onStreamEvent("workflow_suggestion", (msg) => {
  if (!msg.steps?.length) return;
  if (_workflowSave?.state === "asking") _workflowSave.card.remove();
  _workflowSave = createWorkflowSave(msg);
  showWorkflowCard(_workflowSave.card);
});

onStreamEvent("workflow_saved", (msg) => {
  const card = workflowSavedCard(msg.title, msg.steps ?? []);
  if (_workflowSave) {
    clearTimeout(_workflowSave.timer);
    _workflowSave.card.replaceWith(card);
    _workflowSave = null;
  } else {
    showWorkflowCard(card);
  }
});

onStreamEvent("workflow_replay", (msg) => {
  endWorkflowReplay();
  _workflowReplay = createWorkflowReplay({ title: msg.title, steps: msg.steps ?? [] });
  showWorkflowCard(_workflowReplay.card);
});

onStreamEvent("plan_step", (msg) => {
  _workflowReplay?.advanceTo(msg.index + 1);
});

onStreamEvent("plan_drift", (msg) => {
  _workflowReplay?.drift(msg.index, msg.actualTool);
});

onStreamEvent("turn_complete", endWorkflowReplay);
