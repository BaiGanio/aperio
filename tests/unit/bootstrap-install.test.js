import "#require-box";
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateBundledEngine } from "../../bootstrap.js";
import { ENGINE_BUILD, enginePackage, installEngine, needsEngineUpdate } from "../../lib/helpers/llamacpp/engineInstall.js";

const root = mkdtempSync(join(tmpdir(), "aperio-engine-"));

const ODD = join(root, 'a "$(touch pwned)" b');
const archive = join(ODD, "engine.tgz");
const vendorDir = join(ODD, "vendor");
const binary = join(vendorDir, "llama-server");
const pkg = { url: "https://example.invalid/engine.tgz", sha: createHash("sha256").update("tarball").digest("hex") };

let calls;
const release = (files, failAt) => async (program, args) => {
  calls.push([program.split("/").at(-1), args]);
  if (program === failAt || program.endsWith(`/${failAt}`)) throw new Error(`${failAt} failed`);
  if (program === "curl") writeFileSync(args.at(-1), "tarball");
  if (program === "tar") for (const [name, text] of Object.entries(files)) writeFileSync(join(args[3], name), text);
};
const install = (run, over = {}) => installEngine({ vendorDir, archive, run, pkg, platform: "linux", ...over });
const vendorFiles = () => readdirSync(vendorDir).sort();

beforeEach(() => {
  rmSync(ODD, { recursive: true, force: true });
  mkdirSync(vendorDir, { recursive: true });
  calls = [];
});

after(() => rmSync(root, { recursive: true, force: true }));

describe("installEngine", () => {
  test("passes a folder name with quotes and shell code as one plain argument", async () => {
    await install(release({ "llama-server": "engine" }));
    assert.deepEqual(calls.map(([program]) => program), ["curl", "tar", "llama-server"]);
    assert.ok(calls[0][1].includes(archive) && calls[0][1].includes(pkg.url));
    assert.deepEqual(calls[1][1].slice(0, 2), ["-xzf", archive]);
    assert.equal(statSync(binary).mode & 0o777, 0o755);
    assert.equal(existsSync(archive), false);
    assert.deepEqual(vendorFiles(), [".aperio-engine.json", "llama-server"]);
  });

  test("refuses a download with a wrong checksum and never unpacks it", async () => {
    await assert.rejects(install(release({}), { pkg: { ...pkg, sha: "0".repeat(64) } }), /checksum mismatch/);
    assert.deepEqual(calls.map(([program]) => program), ["curl"]);
  });

  test("replaces only engine files: old ones go, other files in the folder stay", async () => {
    await install(release({ "llama-server": "old", "libllama.1.so": "old" }));
    writeFileSync(join(vendorDir, "models.ini"), "mine");
    rmSync(join(vendorDir, ".aperio-engine.json"));
    writeFileSync(join(vendorDir, "ggml-metal.old"), "old");
    await install(release({ "llama-server": "new", "libllama.2.so": "new" }));
    assert.equal(readFileSync(binary, "utf8"), "new");
    assert.deepEqual(vendorFiles(), [".aperio-engine.json", "libllama.2.so", "llama-server", "models.ini"]);
  });

  for (const step of ["curl", "tar", "llama-server"]) test(`the old engine stays when ${step} fails`, async () => {
    writeFileSync(binary, "old");
    await assert.rejects(install(release({ "llama-server": "new" }, step)), new RegExp(`${step} failed`));
    assert.equal(readFileSync(binary, "utf8"), "old");
    assert.deepEqual(vendorFiles(), ["llama-server"]);
    assert.equal(existsSync(archive), false);
  });
});

describe("needsEngineUpdate", () => {
  const says = (text) => () => text;

  test("no bundled engine: nothing to update", () => {
    assert.equal(needsEngineUpdate(vendorDir, says("version: 9938"), "linux"), false);
  });

  test("the first bundled engine has no stamp and is known by its build number", () => {
    writeFileSync(binary, "engine");
    assert.equal(needsEngineUpdate(vendorDir, says("version: 9938 (abc)"), "linux"), true);
    assert.equal(needsEngineUpdate(vendorDir, says("version: 1.2.0 (build 13368, commit 7b)"), "linux"), false, "an engine that the user put there is not replaced");
    assert.equal(needsEngineUpdate(vendorDir, says(""), "linux"), false);
  });

  test("a stamp tells the build", async () => {
    await install(release({ "llama-server": "engine" }));
    assert.equal(needsEngineUpdate(vendorDir, says(""), "linux"), false);
    writeFileSync(join(vendorDir, ".aperio-engine.json"), JSON.stringify({ build: "b10000", files: [] }));
    assert.equal(needsEngineUpdate(vendorDir, says(""), "linux"), true);
  });
});

describe("updateBundledEngine", () => {
  const name = process.platform === "win32" ? "llama-server.exe" : "llama-server";

  test("a failed update does not stop the start", async () => {
    writeFileSync(join(vendorDir, name), "old");
    const readVersion = () => "version: 9938";
    assert.equal(await updateBundledEngine({ vendorDir, readVersion, install: async () => { throw new Error("offline"); } }), false);
    assert.equal(await updateBundledEngine({ vendorDir, readVersion, install: async () => {} }), true);
  });

  test("a current engine is not downloaded again", async () => {
    writeFileSync(join(vendorDir, name), "engine");
    writeFileSync(join(vendorDir, ".aperio-engine.json"), JSON.stringify({ build: ENGINE_BUILD, files: [] }));
    assert.equal(await updateBundledEngine({ vendorDir, install: async () => { throw new Error("must not download"); } }), false);
  });
});

test("every supported system has a package, and another one gets a clear message", () => {
  for (const [platform, arch] of [["darwin", "arm64"], ["linux", "arm64"], ["linux", "x64"], ["win32", "x64"]]) {
    const { url, sha } = enginePackage(platform, arch);
    assert.ok(url.includes(`/${ENGINE_BUILD}/llama-${ENGINE_BUILD}-bin-`));
    assert.match(sha, /^[0-9a-f]{64}$/);
  }
  assert.throws(() => enginePackage("darwin", "x64"), /Install llama-server yourself/);
});
