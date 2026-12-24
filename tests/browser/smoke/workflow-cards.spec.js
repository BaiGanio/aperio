import { expect, test } from "../fixtures/aperio.js";

const NOTES = ["write_file todo.md", "read_file todo.md", "write_file todo.md"];

async function open(page) {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => window.ws?.readyState)).toBe(1);
  await expect(page.locator(".message.ai").first()).toBeVisible();
}

const dispatch = (page, message) => page.evaluate((msg) => window.Aperio.streamRouter.dispatch(msg), message);

test("a failed save keeps the name, and a saved workflow becomes one line", async ({ page }) => {
  await open(page);
  await dispatch(page, { type: "workflow_suggestion", steps: NOTES, request: "Write todo.md" });
  const card = page.locator(".workflow-card");
  await card.getByLabel("Name").fill("add-notes");
  const answers = page.locator(".message.ai");
  const before = await answers.count();
  await card.getByLabel("Name").press("Enter");
  await expect(card.getByRole("alert")).toHaveText("Could not save the workflow. Your name is still here.");
  await expect(card.getByLabel("Name")).toHaveValue("add-notes");
  await expect(answers).toHaveCount(before);
  await dispatch(page, { type: "workflow_saved", title: "add-notes", steps: NOTES });
  await expect(card).toHaveCount(1);
  await card.getByText("Workflow saved").click();
  await expect(card.locator(".workflow-step")).toHaveText(["1write_file todo.md", "2read_file todo.md", "3write_file todo.md"]);
});

test("a followed workflow fills in its steps, and code in a step stays text", async ({ page }) => {
  await open(page);
  const hostile = "write_file <img src=x onerror=alert(1)>";
  await dispatch(page, { type: "workflow_replay", id: "w", title: "add-notes", steps: ["read_file a.md", hostile] });
  await dispatch(page, { type: "plan_step", index: 0, tool: "read_file", status: "on-track" });
  await expect(page.locator(".workflow-replay .workflow-step.done")).toHaveCount(1);
  await expect(page.locator(".workflow-replay .workflow-step.active")).toHaveText(hostile);
  await expect(page.locator(".workflow-replay img")).toHaveCount(0);
  await dispatch(page, { type: "plan_step", index: 1, tool: "write_file", status: "on-track" });
  await dispatch(page, { type: "turn_complete", turnId: "t", status: "completed" });
  await expect(page.getByRole("status").getByText("Followed your saved workflow")).toBeVisible();
});
