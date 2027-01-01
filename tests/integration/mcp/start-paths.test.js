import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

test("the MCP server starts through a link in a folder with a space, and answers", { timeout: 30_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aperio start "));
  symlinkSync(REPO, join(dir, "my aperio"), "dir");
  const { NODE_ENV: _test, APERIO_PROC_ROLE: _role, ...env } = process.env;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--no-warnings", join(dir, "my aperio", "mcp", "index.js")],
    env: { ...env, DB_BACKEND: "sqlite", SQLITE_PATH: join(dir, "aperio.db"), APERIO_DB_ENCRYPT: "off", EMBEDDING_PROVIDER: "none", APERIO_RUNTIME_ROOT: dir },
    cwd: dir,
    stderr: "pipe",
  });
  const badLines = [];
  const client = new Client({ name: "start-paths-test", version: "0" });
  t.after(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  transport.onerror = (err) => badLines.push(err.message);
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "recall"));
  assert.deepEqual(badLines, []);
});
