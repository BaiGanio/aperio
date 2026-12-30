import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWithPaths } from "../../../lib/routes/paths.js";
import { makeMemoryInterruptStore } from "../../../lib/security/memoryInterruptStore.js";
import { writeFileHandler } from "../../../mcp/tools/files/write.js";
import { approveConfirmation } from "../../../lib/routes/api-interrupts.js";

test("approving a pending write runs the saved write without calling write_file again", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aperio-approve-write-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, "notes.md");
  writeFileSync(target, "one\ntwo\nthree\n");
  const store = makeMemoryInterruptStore();

  await runWithPaths([dir], [dir], dir, async () => {
    const proposal = await writeFileHandler({ store }, { path: target, content: "one\ntwo\nthree\nfour\n", __tainted: true });
    const token = proposal.content[0].text.match(/Token:\s*(\S+)/)?.[1];
    assert.ok(token, "the tainted overwrite is proposed with a token");
    assert.equal(readFileSync(target, "utf8"), "one\ntwo\nthree\n", "nothing is written before approval");

    const callTool = async () => { throw new Error("approve must not call write_file again: its schema needs path"); };
    const text = await approveConfirmation({ store, callTool, token, tool: "write_file" });

    assert.doesNotMatch(text, /❌/);
    assert.equal(readFileSync(target, "utf8"), "one\ntwo\nthree\nfour\n");
  });
});
