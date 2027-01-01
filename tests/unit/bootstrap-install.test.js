import "#require-box";
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { assertMode } from "../helpers/fileMode.js";
import { updateBundledEngine } from "../../bootstrap.js";
import { ensureLlamaCppVendorOnPath } from "../../lib/helpers/llamacppBinary.js";
import { ENGINE_BUILD, enginePackage, installEngine, needsEngineUpdate, oldEngineNotice } from "../../lib/helpers/llamacpp/engineInstall.js";

const root = mkdtempSync(join(tmpdir(), "aperio-engine-"));

const ODD = join(root, process.platform === "win32" ? "a '$(touch pwned)' b" : 'a "$(touch pwned)" b');
const archive = join(ODD, "engine.tgz");
const vendorDir = join(ODD, "vendor");
const binary = join(vendorDir, "llama-server");
const pkg = { url: "https://example.invalid/engine.tgz", sha: createHash("sha256").update("tarball").digest("hex") };

let calls;
const release = (files, failAt) => async (program, args) => {
  calls.push([basename(program), args]);
  if (basename(program) === failAt) throw new Error(`${failAt} failed`);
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
    assertMode(binary, 0o755);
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

  test("a first install that stops while it unpacks does not count as installed, and the next try works (F-R4-A01-5)", async () => {
    const env = { LLAMACPP_VENDOR_DIR: vendorDir, PATH: "" };
    const ready = () => ensureLlamaCppVendorOnPath({ env, platform: "linux" });
    const unpack = release({ "llama-server": "engine" });
    const diskFull = async (program, args) => {
      await unpack(program, args);
      if (program === "tar") throw new Error("no space left");
    };
    await assert.rejects(install(diskFull), /no space left/);
    assert.equal(ready(), false);
    assert.deepEqual(vendorFiles(), []);
    await install(unpack);
    assert.equal(ready(), true);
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

function hasPackage() {
  try {
    return Boolean(enginePackage());
  } catch {
    return false;
  }
}

describe("updateBundledEngine", () => {
  const name = process.platform === "win32" ? "llama-server.exe" : "llama-server";

  test("a failed update does not stop the start", { skip: !hasPackage() && "no engine package for this computer" }, async () => {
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

describe("oldEngineNotice", () => {
  const BREW = "/opt/homebrew/Cellar/llama.cpp/1.1.0/bin/llama-server";
  const notice = (engine, version) => oldEngineNotice(() => version, { find: () => engine, vendorDir });

  test("names brew only for an engine from Homebrew", () => {
    assert.match(notice(BREW, "version: 1.1.0 (build 12000, commit abc)"), /build 12000.*brew upgrade llama\.cpp/);
    for (const engine of ["/usr/bin/llama-server", "C:\\Tools\\llama\\llama-server.exe"]) {
      const text = notice(engine, "version: 9 (abc)");
      assert.match(text, /Update it the same way you installed it/);
      assert.doesNotMatch(text, /brew/);
    }
  });

  test("is silent for a current engine, an unknown version, no engine, and the bundled engine", () => {
    assert.equal(notice(BREW, `version: 9.9.9 (build ${ENGINE_BUILD.slice(1)}, commit abc)`), null);
    assert.equal(notice(BREW, "version: 9.9.9 (build 99999999, commit abc)"), null);
    assert.equal(notice(BREW, "something else"), null);
    assert.equal(notice(null, "version: 1 (abc)"), null);
    assert.equal(notice(binary, "version: 1 (abc)"), null);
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
