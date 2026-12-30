import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWorkspaceDirective } from "../../../lib/helpers/workspaceDirective.js";

const text = buildWorkspaceDirective("/app/var/scratch/s1", ["/app", "/data/Trash/Librarian"], "/app");

test("the directive lists every allowed folder, the Aperio folder and the scratch workspace", () => {
  for (const path of ["/app", "/data/Trash/Librarian", "/app/var/scratch/s1"]) {
    assert.ok(text.includes(`\`${path}\``), path);
  }
});

test("the directive sends named folders to the list, not to the Aperio folder", () => {
  assert.match(text, /When the user names a folder, project or repo, find the allowed folder/);
  assert.doesNotMatch(text, /always construct paths from the project root/);
});
