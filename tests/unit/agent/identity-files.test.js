import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import logger from "../../../lib/helpers/logger.js";
import { loadIdentity, saveIdentity } from "../../../lib/agent/identity-files.js";

function makeRoot(t, files, setting) {
  const box = mkdtempSync(join(tmpdir(), "aperio-identity-"));
  const root = join(box, "app");
  for (const [name, text] of Object.entries({ "app/id/whoami.md": "default", ...files })) {
    mkdirSync(dirname(join(box, name)), { recursive: true });
    writeFileSync(join(box, name), text);
  }
  const saved = process.env.APERIO_IDENTITY_FILE;
  if (setting === undefined) delete process.env.APERIO_IDENTITY_FILE; else process.env.APERIO_IDENTITY_FILE = setting;
  const warn = t.mock.method(logger, "warn", () => {});
  t.after(() => {
    if (saved === undefined) delete process.env.APERIO_IDENTITY_FILE; else process.env.APERIO_IDENTITY_FILE = saved;
    rmSync(box, { recursive: true, force: true });
  });
  return { box, root, warnings: () => warn.mock.callCount() };
}

describe("loadIdentity (#689)", () => {
  test("uses whoami.md when nothing is set", (t) => {
    const { root, warnings } = makeRoot(t, {});
    assert.deepEqual(loadIdentity(root), { name: "whoami.md", content: "default" });
    assert.equal(warnings(), 0);
  });

  test("uses the chosen file, also in a subfolder", (t) => {
    const { root } = makeRoot(t, { "app/id/jobs/research.md": "researcher" }, "jobs/research.md");
    assert.deepEqual(loadIdentity(root), { name: "jobs/research.md", content: "researcher" });
  });

  test("var/id wins over id, and a file that is only in var/id works", (t) => {
    const { root } = makeRoot(t, { "app/id/team.md": "shipped", "app/var/id/team.md": "edited" }, "team.md");
    assert.equal(loadIdentity(root).content, "edited");
    rmSync(join(root, "id", "team.md"));
    assert.equal(loadIdentity(root).content, "edited");
  });

  for (const bad of ["missing.md", "../secret.md", "jobs/../../secret.md", "notes.txt", "/etc/hosts", "ABSOLUTE"]) {
    test(`falls back to whoami.md with a warning: ${bad}`, (t) => {
      const { box, root, warnings } = makeRoot(t, { "secret.md": "secret", "app/id/notes.txt": "text" }, bad);
      if (bad === "ABSOLUTE") process.env.APERIO_IDENTITY_FILE = join(box, "secret.md");
      assert.deepEqual(loadIdentity(root), { name: "whoami.md", content: "default" });
      assert.equal(warnings(), 1);
    });
  }

  test("does not follow a link that leaves the folder", (t) => {
    const { box, root } = makeRoot(t, { "secret.md": "secret" }, "link.md");
    symlinkSync(join(box, "secret.md"), join(root, "id", "link.md"));
    assert.equal(loadIdentity(root).name, "whoami.md");
  });
});

describe("saveIdentity (#689)", () => {
  test("writes to var/id and leaves the shipped file", (t) => {
    const { root } = makeRoot(t, { "app/id/jobs/team.md": "shipped" }, "jobs/team.md");
    saveIdentity(root, "jobs/team.md", "edited");
    assert.equal(loadIdentity(root).content, "edited");
    assert.equal(readFileSync(join(root, "id", "jobs", "team.md"), "utf8"), "shipped");
  });

  test("does not write through a link that leaves the folder", (t) => {
    const { box, root } = makeRoot(t, { "secret.md": "secret", "app/var/id/keep.md": "" });
    symlinkSync(join(box, "secret.md"), join(root, "var", "id", "whoami.md"));
    symlinkSync(join(box, "new.md"), join(root, "var", "id", "dangling.md"));
    symlinkSync(box, join(root, "var", "id", "out"));
    for (const name of ["whoami.md", "dangling.md", "out/new.md"]) assert.throws(() => saveIdentity(root, name, "x"), /outside/);
    assert.equal(readFileSync(join(box, "secret.md"), "utf8"), "secret");
    assert.equal(existsSync(join(box, "new.md")), false);
  });
});
