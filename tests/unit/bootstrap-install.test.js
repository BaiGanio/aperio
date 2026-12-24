import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { installTarball } from "../../bootstrap.js";

const skip = process.platform === "win32" ? "the tarball install is for macOS and Linux" : false;

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "aperio-engine-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "build"));
  writeFileSync(join(root, "build/llama-server"), "engine");
  const source = join(root, "source.tgz");
  execFileSync("tar", ["-czf", source, "-C", root, "build"]);
  const odd = join(root, 'a "$(touch pwned)" b');
  mkdirSync(odd);
  return {
    source,
    url: pathToFileURL(source).href,
    sha: createHash("sha256").update(readFileSync(source)).digest("hex"),
    archive: join(odd, "engine.tgz"),
    vendorDir: join(odd, "vendor"),
  };
}

test("installs into a folder whose name has quotes and shell code", { skip }, async (t) => {
  const { url, sha, archive, vendorDir } = setup(t);
  await installTarball({ url, sha, archive, vendorDir });
  const binary = join(vendorDir, "llama-server");
  assert.equal(readFileSync(binary, "utf8"), "engine");
  assert.equal(statSync(binary).mode & 0o777, 0o755);
  assert.ok(!existsSync(archive));
  assert.ok(!existsSync("pwned"));
});

test("refuses a download with a wrong checksum", { skip }, async (t) => {
  const { url, archive, vendorDir } = setup(t);
  await assert.rejects(installTarball({ url, sha: "0".repeat(64), archive, vendorDir }), /checksum mismatch/);
  assert.ok(!existsSync(join(vendorDir, "llama-server")));
});
