import "#require-box";
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { installMemfs } from "../helpers/memfs.js";

const mem = installMemfs();
const savedRoot = process.env.APERIO_RUNTIME_ROOT;
process.env.APERIO_RUNTIME_ROOT = `${mem.root}/runtime`;
const { installTarball } = await import("../../bootstrap.js");

const URL = "https://example.invalid/engine.tgz";
const ODD = `${mem.root}/a "$(touch pwned)" b`;
const archive = `${ODD}/engine.tgz`;
const vendorDir = `${ODD}/vendor`;
const binary = resolve(vendorDir, "llama-server");
const sha = createHash("sha256").update("tarball").digest("hex");

let calls;
const fakeRun = async (program, args) => {
  calls.push([program, args]);
  if (program === "curl") mem.writeFile(archive, "tarball");
  if (program === "tar") mem.writeFile(binary, "engine");
};

beforeEach(() => {
  mem.reset();
  mem.mkdirp(ODD);
  calls = [];
});

after(() => {
  mem.restore();
  if (savedRoot === undefined) delete process.env.APERIO_RUNTIME_ROOT;
  else process.env.APERIO_RUNTIME_ROOT = savedRoot;
});

test("passes a folder name with quotes and shell code as one plain argument", async () => {
  await installTarball({ url: URL, sha, archive, vendorDir }, fakeRun);
  assert.deepEqual(calls, [
    ["curl", ["-fL", URL, "-o", archive]],
    ["tar", ["-xzf", archive, "-C", vendorDir, "--strip-components=1"]],
  ]);
  assert.equal(mem.vfs.get(mem.toKey(binary)).mode, 0o755);
  assert.equal(mem.exists(archive), false);
});

test("refuses a download with a wrong checksum and never unpacks it", async () => {
  await assert.rejects(installTarball({ url: URL, sha: "0".repeat(64), archive, vendorDir }, fakeRun), /checksum mismatch/);
  assert.deepEqual(calls.map(([program]) => program), ["curl"]);
});
