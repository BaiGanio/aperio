import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boxedCommand } from "../../../scripts/test-box.js";
import { LIVE_TESTS, liveBox } from "./live-box.mjs";

const box = () => liveBox({
  env: { HOUSEHOLD_ROOT: "/Users/me/bills", HF_HUB_CACHE: "/Users/me/models", PATH: "/none:/brew/bin" },
  home: "/Users/me",
  command: "llama-server",
  realpath: (file) => {
    if (file.startsWith("/none") || file.includes(".cache")) throw new Error("missing");
    return file.replace("/brew/bin", "/brew/Cellar/bin");
  },
});

const onlyMac = { skip: process.platform === "win32" && "the live box is only for macOS" };

test("every live test loads the guard before anything else", () => {
  for (const script of Object.values(LIVE_TESTS)) {
    assert.equal(readFileSync(script, "utf8").split("\n")[0], 'import "./require-box.mjs";', script);
  }
});

test("the live box reads the bills and the models, and always uses the local engine", onlyMac, () => {
  assert.deepEqual(box(), {
    cwdInRuntimeRoot: true,
    readable: ["/Users/me/bills", "/Users/me/models"],
    programs: ["/brew/Cellar/bin/llama-server"],
    env: {
      NODE_ENV: undefined,
      HOUSEHOLD_ROOT: "/Users/me/bills",
      DOCINT_EVALUATION_PROVIDER: "llamacpp",
      LLAMACPP_CHECK_UPDATES: "off",
      LLAMA_CACHE: "/Users/me/models",
      LLAMACPP_VENDOR_DIR: "/brew/Cellar/bin",
    },
  });
});

test("the live box opens the bills and models for reading only, and keeps var closed", onlyMac, () => {
  const { readable, programs } = box();
  const { args } = boxedCommand({
    file: "/bin/node", args: [], root: "/Users/me/repo", tag: "t", platform: "darwin",
    tmp: "/private/tmp-x", home: "/Users/me", readable, programs,
  });
  const lines = args[1].split("\n");
  const writable = lines.filter((line) => line.startsWith("(allow file-write*")).join("\n");
  const opened = lines.findIndex((line) => line.startsWith("(allow file-read* "));
  const closed = lines.findIndex((line) => line.startsWith("(deny file-read-data") && line.includes('"/Users/me/repo/var"'));
  for (const folder of readable) {
    assert.ok(lines[opened].includes(JSON.stringify(folder)), folder);
    assert.ok(!writable.includes(folder), folder);
  }
  assert.ok(!writable.includes("/Users/me/repo/var"));
  assert.ok(closed > opened);
  assert.ok(args[1].includes('(allow process-exec (literal "/brew/Cellar/bin/llama-server"))'));
});
