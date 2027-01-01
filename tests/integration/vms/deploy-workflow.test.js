import "#require-box";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");
const read = (path) => readFileSync(resolve(ROOT, path), "utf8");
const deploy = read(".github/workflows/cd.k3s-deploy.yml");
const release = read(".github/workflows/cd.release.yml");
const onWindows = process.platform === "win32" && "the steps run in bash on GitHub's Linux runners";

function stepScript(workflow, name) {
  const lines = workflow.slice(workflow.indexOf(`- name: ${name}`)).split("\n");
  const start = lines.findIndex((line) => /^\s+run: \|$/.test(line));
  const indent = lines[start + 1].match(/^\s*/)[0];
  const end = lines.findIndex((line, i) => i > start && line.trim() && !line.startsWith(indent));
  return lines.slice(start + 1, end === -1 ? undefined : end).map((line) => line.slice(indent.length)).join("\n");
}

let dir;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();

function commit(path) {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, String(Math.random()));
  git("add", ".");
  git("commit", "-q", "-m", path);
  return git("rev-parse", "HEAD");
}

function runStep(script, env, fakes = {}) {
  const functions = Object.entries(fakes).map(([name, body]) => `${name}() { ${body}; }`).join("\n");
  const output = join(dir, ".git", "output");
  writeFileSync(output, "");
  const result = spawnSync("bash", ["-c", `${functions}\n${script}`], {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "BaiGanio/aperio", GITHUB_REPOSITORY_OWNER: "BaiGanio", ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => line.split("=")));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aperio-workflow-"));
  git("init", "-q", "-b", "master");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("which commits are built for the Pi", { skip: onWindows }, () => {
  function decide({ built, event = "workflow_run" }) {
    const labels = built ? { "org.opencontainers.image.revision": built } : undefined;
    const docker = built === null ? "return 1" : `echo '${JSON.stringify({ config: { Labels: labels } })}'`;
    return runStep(stepScript(deploy, "Compare with the commit in the newest image"), { EVENT_NAME: event }, { docker }).deploy;
  }

  test("a commit that was pushed during an older deploy is built (F-R4-A22-1)", () => {
    const a = commit("lib/a.js");
    commit("lib/c.js");
    assert.equal(decide({ built: a }), "true");
  });

  test("a commit that is in the image already, or is older, is not built", () => {
    const old = commit("lib/a.js");
    const newest = commit("lib/b.js");
    assert.equal(decide({ built: newest }), "false");
    git("checkout", "-q", old);
    assert.equal(decide({ built: newest }), "false");
  });

  for (const folder of ["skills/pptx/SKILL.md", "id/whoami.md", "lib/a.js", ".dockerignore"]) {
    test(`a change only in ${folder} is built (F-R4-A22-2)`, () => {
      const base = commit("README.md");
      commit(folder);
      assert.equal(decide({ built: base }), "true");
    });
  }

  test("a change only in tests or docs is not built", () => {
    const base = commit("lib/a.js");
    commit("tests/a.test.js");
    commit("docs/a.md");
    assert.equal(decide({ built: base }), "false");
  });

  test("an image without a label, an unknown commit, no answer, or a start by hand is built", () => {
    commit("docs/a.md");
    assert.equal(decide({ built: "" }), "true");
    assert.equal(decide({ built: "f".repeat(40) }), "true");
    assert.equal(decide({ built: null }), "true");
    assert.equal(decide({ built: git("rev-parse", "HEAD"), event: "workflow_dispatch" }), "true");
  });

  test("the image carries the commit that was really checked out", () => {
    assert.match(deploy, /BUILT_SHA=\$\(git rev-parse HEAD\)/);
    assert.match(deploy, /labels: org\.opencontainers\.image\.revision=\$\{\{ env\.BUILT_SHA \}\}/);
    assert.match(deploy, /aperio:\$\{\{ env\.BUILT_SHA \}\}/);
  });
});

describe("packaging an old tag (F-R4-A22-3)", { skip: onWindows }, () => {
  function resolveMode(tag) {
    return runStep(stepScript(release, "Resolve mode"), { TAG_INPUT: tag });
  }

  beforeEach(() => {
    commit("a");
    for (const tag of ["v0.69.1", "v1.2.4", "v1.10.0-beta.1", "v1.10.0", "archive/v2-final"]) git("tag", tag);
  });

  test("only the newest version counts as newest", () => {
    assert.deepEqual(resolveMode("v0.69.1"), { mode: "package", new_v: "0.69.1", newest: "false" });
    assert.equal(resolveMode("v1.10.0-beta.1").newest, "false");
    assert.deepEqual(resolveMode("v1.10.0"), { mode: "package", new_v: "1.10.0", newest: "true" });
    assert.deepEqual(resolveMode(""), { mode: "bump", newest: "true" });
  });

  test("the installer branch moves only for the newest version", () => {
    const job = release.slice(release.indexOf("  sync-release-branch:\n"));
    assert.match(job, /^    if: needs\.version\.outputs\.new_v != '' && needs\.version\.outputs\.newest == 'true'$/m);
    assert.match(release, /^      newest: +\$\{\{ steps\.mode\.outputs\.newest \}\}$/m);
  });

  for (const [newest, expected] of [["false", "release edit v0.69.1 --draft=false --latest=false"], ["true", "release edit v0.69.1 --draft=false"]]) {
    test(`publish with newest=${newest}`, () => {
      const calls = join(dir, ".git", "calls");
      const script = stepScript(release, "Publish Release").replaceAll("${{ needs.version.outputs.new_v }}", "0.69.1");
      runStep(script, { NEWEST: newest }, { gh: `echo "$@" > "${calls}"` });
      assert.equal(readFileSync(calls, "utf8").trim(), expected);
    });
  }
});

test("a local image build leaves private files out (F-R4-A22-5)", () => {
  const ignored = new Set(read(".dockerignore").split("\n").map((line) => line.trim()));
  for (const entry of [".sqlite/", ".claude/", "trash/", "**/*.env", ".env", "var/", ".git"]) assert.ok(ignored.has(entry), entry);
});
