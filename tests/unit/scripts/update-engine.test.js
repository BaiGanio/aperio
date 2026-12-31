import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { engineReleaseFrom, isNewer } from "../../../scripts/update-engine.js";
import { ENGINE_BUILD, enginePackage } from "../../../lib/helpers/llamacpp/engineInstall.js";

const SHA = "a".repeat(64);
const FILES = { "linux-x64": { file: "bin-ubuntu-vulkan-x64.tar.gz" } };
const asset = (over = {}) => ({ name: "llama-b20000-bin-ubuntu-vulkan-x64.tar.gz", size: 1024 ** 2, digest: `sha256:${SHA}`, ...over });
const nightly = (over) => ({ tag_name: "b20000", assets: [asset({ name: "other.zip" }), asset(over)] });

test("takes the name, the size and the checksum from the release", () => {
  assert.deepEqual(engineReleaseFrom({ tag_name: "v1.3.0" }, nightly(), FILES), {
    release: "1.3.0", build: "b20000", packages: { "linux-x64": { file: FILES["linux-x64"].file, bytes: 1024 ** 2, sha: SHA } },
  });
});

test("refuses a release with a missing file, no checksum, or a strange name", () => {
  assert.throws(() => engineReleaseFrom({ tag_name: "v1.3.0" }, nightly({ name: "renamed.tar.gz" }), FILES), /has no llama-b20000-bin-ubuntu/);
  assert.throws(() => engineReleaseFrom({ tag_name: "v1.3.0" }, nightly({ digest: null }), FILES), /sha256/);
  assert.throws(() => engineReleaseFrom({ tag_name: "v1; rm -rf ~" }, nightly(), FILES), /strange release name/);
});

test("only a higher build is newer", () => {
  assert.equal(isNewer({ build: "b13368" }, { build: "b9938" }), true);
  assert.equal(isNewer({ build: "b9938" }, { build: "b13368" }), false);
  assert.equal(isNewer({ build: "b9938" }, { build: "b9938" }), false);
});

test("the version file in the repo is complete", () => {
  const { build, packages } = JSON.parse(readFileSync(new URL("../../../lib/helpers/llamacpp/engine-release.json", import.meta.url), "utf8"));
  assert.equal(build, ENGINE_BUILD);
  for (const system of Object.keys(packages)) {
    const [platform, arch] = system.split("-");
    assert.match(enginePackage(platform, arch).sha, /^[0-9a-f]{64}$/);
    assert.match(enginePackage(platform, arch).size, /^\d+ MB$/);
  }
});
