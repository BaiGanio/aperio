import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeAgentSpec } from "../../../lib/agent/spec.js";
import { assertSpecCanBeEnforced, createSpecPermissionGuard } from "../../../lib/agent/spec-permissions.js";

const DENIED = /Permission denied/;

function sandbox(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aperio-spec-perm-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const allowed = path.join(root, "allowed");
  const outside = path.join(root, "outside");
  fs.mkdirSync(allowed);
  fs.mkdirSync(outside);
  return { allowed, outside };
}

function guardFor(spec) {
  return createSpecPermissionGuard(normalizeAgentSpec({ id: "child", ...spec }));
}

test("allows a read inside filesystem.read", async (t) => {
  const { allowed } = sandbox(t);
  const guard = guardFor({ filesystem: { read: [allowed] } });
  assert.equal(await guard("read_file", { path: path.join(allowed, "a.txt") }), null);
});

test("refuses a read outside filesystem.read", async (t) => {
  const { allowed, outside } = sandbox(t);
  const guard = guardFor({ filesystem: { read: [allowed] } });
  assert.match(await guard("read_file", { path: path.join(outside, "a.txt") }), DENIED);
});

test("refuses a .. segment that climbs out of filesystem.read", async (t) => {
  const { allowed } = sandbox(t);
  const guard = guardFor({ filesystem: { read: [allowed] } });
  assert.match(await guard("grep_files", { path: `${allowed}/../outside/a.txt` }), DENIED);
});

test("refuses a symlink inside filesystem.read that points outside it", async (t) => {
  const { allowed, outside } = sandbox(t);
  fs.writeFileSync(path.join(outside, "secret.txt"), "x");
  fs.symlinkSync(outside, path.join(allowed, "link"));
  const guard = guardFor({ filesystem: { read: [allowed] } });
  assert.match(await guard("read_file", { path: path.join(allowed, "link", "secret.txt") }), DENIED);
});

test("a read grant does not allow a write", async (t) => {
  const { allowed } = sandbox(t);
  const guard = guardFor({ filesystem: { read: [allowed] } });
  assert.match(await guard("write_file", { path: path.join(allowed, "a.txt"), content: "x" }), DENIED);
  assert.match(await guard("delete_file", { path: path.join(allowed, "a.txt") }), DENIED);
});

test("allows a write inside filesystem.write", async (t) => {
  const { allowed } = sandbox(t);
  const guard = guardFor({ filesystem: { write: [allowed] } });
  assert.equal(await guard("edit_file", { path: path.join(allowed, "a.txt") }), null);
});

test("an empty filesystem spec denies every path", async (t) => {
  const { allowed } = sandbox(t);
  const guard = guardFor({});
  assert.match(await guard("read_file", { path: path.join(allowed, "a.txt") }), DENIED);
});

test("checks every path argument of a tool", async (t) => {
  const { allowed, outside } = sandbox(t);
  const guard = guardFor({ filesystem: { read: [allowed], write: [allowed] } });
  assert.equal(await guard("office_convert", { input: path.join(allowed, "a.docx"), output: allowed }), null);
  assert.match(await guard("office_convert", { input: path.join(allowed, "a.docx"), output: outside }), DENIED);
});

test("refuses shell and script tools", async (t) => {
  const { allowed } = sandbox(t);
  const guard = guardFor({ filesystem: { read: [allowed], write: [allowed], execute: [allowed] } });
  assert.match(await guard("run_shell", { command: "ls" }), DENIED);
  assert.match(await guard("run_node_script", { script: path.join(allowed, "a.js") }), DENIED);
  assert.match(await guard("run_python_script", { script: path.join(allowed, "a.py") }), DENIED);
});

test("a read memory scope allows recall and refuses memory writes", async () => {
  const guard = guardFor({ memoryScopes: [{ name: "user", access: "read" }] });
  assert.equal(await guard("recall", { query: "x" }), null);
  for (const name of ["remember", "propose_memory", "update_memory", "forget"]) {
    assert.match(await guard(name, { title: "t", content: "c" }), DENIED, name);
  }
});

test("the self scope does not open user memories", async () => {
  const guard = guardFor({ memoryScopes: [{ name: "self", access: "read-write" }] });
  assert.equal(await guard("self_recall", {}), null);
  assert.equal(await guard("self_remember", { content: "c" }), null);
  assert.match(await guard("recall", {}), DENIED);
});

test("empty memoryScopes and access none deny every memory tool", async () => {
  for (const spec of [{}, { memoryScopes: [{ name: "user", access: "none" }, { name: "self", access: "none" }] }]) {
    const guard = guardFor(spec);
    assert.match(await guard("recall", {}), DENIED);
    assert.match(await guard("self_recall", {}), DENIED);
    assert.match(await guard("self_wiki_write", {}), DENIED);
  }
});

test("a network tool passes only when the allowlist names it", async () => {
  const args = { url: "https://example.invalid" };
  assert.match(await guardFor({})("fetch_url", args), DENIED);
  assert.equal(await guardFor({ toolAllowlist: ["fetch_url"] })("fetch_url", args), null);
});

test("refuses providers whose own tools skip the spec checks", () => {
  assert.throws(() => assertSpecCanBeEnforced("codex"), /codex/);
  for (const name of ["claude-code", "llamacpp", "anthropic", "deepseek", "gemini", "mock"]) {
    assert.doesNotThrow(() => assertSpecCanBeEnforced(name));
  }
});

test("a tool that the guard does not know is refused, unless the allowlist names it", async () => {
  const guard = guardFor({ filesystem: { read: ["/x"] } });
  for (const name of ["wiki_write", "doc_batch", "code_context", "db_query", "fetch_url", "no_such_tool"]) {
    assert.match(await guard(name, {}), DENIED, name);
  }
  assert.equal(await guardFor({ toolAllowlist: ["doc_batch"] })("doc_batch", {}), null);
  for (const name of ["load_skill", "generate_xlsx", "db_normalize_amount"]) assert.equal(await guard(name, {}), null, name);
});

test("a tool that writes to a default path needs write access there", async (t) => {
  const { allowed } = sandbox(t);
  const input = path.join(allowed, "a.xlsx");
  const readOnly = guardFor({ filesystem: { read: [allowed] }, memoryScopes: ["user"] });
  assert.match(await readOnly("office_convert", { job: "recalc", input }), DENIED);
  assert.match(await readOnly("export_data", {}), DENIED);
  const writable = guardFor({ filesystem: { read: [allowed], write: [allowed] } });
  assert.equal(await writable("office_convert", { job: "recalc", input }), null);
});

test("only the chosen kind of limit is enforced", async (t) => {
  const { allowed, outside } = sandbox(t);
  const spec = normalizeAgentSpec({ id: "job", filesystem: { read: [allowed] } });
  const files = createSpecPermissionGuard(spec, { filesystem: true, memory: false });
  assert.equal(await files("recall", {}), null);
  assert.match(await files("read_file", { path: path.join(outside, "a") }), DENIED);
  const memory = createSpecPermissionGuard(normalizeAgentSpec({ id: "job", memoryScopes: ["user"] }), { filesystem: false, memory: true });
  assert.equal(await memory("read_file", { path: path.join(outside, "a") }), null);
  assert.match(await memory("remember", {}), DENIED);
  assert.match(await memory("run_shell", {}), DENIED);
});
