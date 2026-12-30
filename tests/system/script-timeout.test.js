import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { collectOutput } from "../../mcp/tools/shell.js";
import { groupOptions } from "../../mcp/tools/shell/childGroup.js";

const start = (source) => spawn(process.execPath, ["-e", source], { stdio: ["ignore", "pipe", "pipe"], ...groupOptions });
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("a script that ignores SIGTERM, and its helper process, are gone after the limit", { timeout: 15_000 }, async () => {
  const stubborn = "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);";
  const child = start(`const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(stubborn)}],{stdio:'ignore'});console.log(c.pid);${stubborn}`);
  const result = await collectOutput(child, "test", 700);
  assert.equal(result.timedOut, true);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(isAlive(child.pid), false);
  assert.equal(isAlive(Number(result.stdout)), false);
});

test("a helper process left behind by a finished script is stopped", { timeout: 15_000 }, async () => {
  const child = start("const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});c.unref();console.log(c.pid)");
  const result = await collectOutput(child, "test", 10_000);
  assert.equal(result.exitCode, 0);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(isAlive(Number(result.stdout)), false);
});
