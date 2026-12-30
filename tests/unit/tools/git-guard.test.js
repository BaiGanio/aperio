import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { disarmPlantedGit, existingGitDenies, scanGitEntries } from "../../../mcp/tools/shell/gitGuard.js";

const BAD_CONFIG = "[core]\n\trepositoryformatversion = 0\n\tfsmonitor = \"touch x\"\n";
const PLAIN_CONFIG = "[core]\n\trepositoryformatversion = 0\n\tbare = false\n[remote \"origin\"]\n\turl = https://github.com/o/r.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch \"main\"]\n\tremote = origin\n\tmerge = refs/heads/main\n";

function makeRoot(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aperio-git-guard-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function plantGitDir(path, config) {
  for (const name of ["objects", "refs", "hooks"]) mkdirSync(join(path, name), { recursive: true });
  writeFileSync(join(path, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(path, "config"), config);
}

describe("existingGitDenies", () => {
  test("covers the settings and hooks of repos, submodules and worktrees that exist", (t) => {
    const root = makeRoot(t);
    const git = join(root, "repo/.git");
    plantGitDir(git, PLAIN_CONFIG);
    plantGitDir(join(git, "modules/libs/one"), PLAIN_CONFIG);
    mkdirSync(join(git, "worktrees/w"), { recursive: true });
    writeFileSync(join(git, "worktrees/w/commondir"), "../..");
    mkdirSync(join(root, "checkout"));
    writeFileSync(join(root, "checkout/.git"), "gitdir: ../repo/.git/worktrees/w");
    const denied = existingGitDenies(scanGitEntries([root]));
    for (const path of ["repo/.git/config", "repo/.git/hooks", "repo/.git/modules/libs/one/config", "repo/.git/modules/libs/one/hooks", "repo/.git/worktrees/w/commondir", "checkout/.git"]) {
      assert.ok(denied.includes(join(root, path)), path);
    }
    assert.ok(!denied.includes(join(git, "commondir")), "a path that does not exist is not denied");
    assert.ok(!denied.includes(join(git, "worktrees/w/hooks")), "a path that does not exist is not denied");
  });
});

describe("disarmPlantedGit", () => {
  const planted = {
    "a folder with settings that start a program": (dir) => plantGitDir(join(dir, ".git"), BAD_CONFIG),
    "a folder with a hook": (dir) => { plantGitDir(join(dir, ".git"), PLAIN_CONFIG); writeFileSync(join(dir, ".git/hooks/pre-commit"), "x"); },
    "a folder that points to other settings": (dir) => { plantGitDir(join(dir, ".git"), PLAIN_CONFIG); writeFileSync(join(dir, ".git/commondir"), "../meta"); },
    "a folder with settings that git cannot read": (dir) => plantGitDir(join(dir, ".git"), "[core\n"),
    "a file": (dir) => writeFileSync(join(dir, ".git"), "gitdir: meta"),
    "a link": (dir) => symlinkSync("meta", join(dir, ".git")),
  };
  for (const [name, plant] of Object.entries(planted)) {
    test(`disarms a new .git: ${name}`, (t) => {
      const root = makeRoot(t);
      const dir = join(root, "a/b");
      mkdirSync(dir, { recursive: true });
      const before = scanGitEntries([root]);
      plant(dir);
      const warnings = disarmPlantedGit([root], before);
      assert.equal(warnings.length, 1, warnings.join("\n"));
      assert.ok(warnings[0].includes(join(dir, ".git")));
      assert.ok(!readdirSync(dir).includes(".git"));
      const kept = readdirSync(dir).find((entry) => entry.startsWith("git-disarmed-"));
      assert.ok(kept, "the entry is kept under a new name");
      assert.equal(existsSync(join(dir, kept, "HEAD")), false, "the kept folder is not a repo");
    });
  }

  test("disarms a pointer that a script adds to a repo that exists, and keeps the repo", (t) => {
    const root = makeRoot(t);
    plantGitDir(join(root, "repo/.git"), PLAIN_CONFIG);
    const before = scanGitEntries([root]);
    writeFileSync(join(root, "repo/.git/commondir"), "../meta");
    assert.equal(disarmPlantedGit([root], before).length, 1);
    assert.equal(existsSync(join(root, "repo/.git/commondir")), false);
    assert.equal(existsSync(join(root, "repo/.git/HEAD")), true);
  });

  test("disarms hooks that a script adds to a repo without a hooks folder", (t) => {
    const root = makeRoot(t);
    const git = join(root, "repo/.git");
    plantGitDir(git, PLAIN_CONFIG);
    rmSync(join(git, "hooks"), { recursive: true });
    const before = scanGitEntries([root]);
    mkdirSync(join(git, "hooks"));
    writeFileSync(join(git, "hooks/pre-commit"), "x");
    assert.equal(disarmPlantedGit([root], before).length, 1);
    assert.equal(existsSync(join(git, "hooks")), false);
  });

  test("leaves a plain new repo alone, for example a clone that the user makes at the same time", (t) => {
    const root = makeRoot(t);
    const before = scanGitEntries([root]);
    plantGitDir(join(root, "clone/.git"), PLAIN_CONFIG);
    writeFileSync(join(root, "clone/.git/hooks/pre-commit.sample"), "x");
    spawnSync("git", ["init", "-q", join(root, "fresh")], { env: { PATH: process.env.PATH, HOME: root } });
    assert.deepEqual(disarmPlantedGit([root], before), []);
    assert.equal(existsSync(join(root, "clone/.git/HEAD")), true);
    assert.equal(existsSync(join(root, "fresh/.git/HEAD")), true);
  });

  test("leaves entries that were there before alone, also with special settings", (t) => {
    const root = makeRoot(t);
    plantGitDir(join(root, "mine/.git"), BAD_CONFIG);
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub/.git"), "gitdir: ../mine/.git");
    assert.deepEqual(disarmPlantedGit([root], scanGitEntries([root])), []);
  });

  test("a link that leads to a new place counts as new", (t) => {
    const root = makeRoot(t);
    symlinkSync("old", join(root, ".git"));
    const before = scanGitEntries([root]);
    rmSync(join(root, ".git"));
    symlinkSync("meta", join(root, ".git"));
    assert.equal(disarmPlantedGit([root], before).length, 1);
  });

  test("says so when a script made too many folders to check", (t) => {
    const root = makeRoot(t);
    const before = scanGitEntries([root], { maxDirs: 3 });
    for (const name of ["a", "b", "c", "d"]) mkdirSync(join(root, name));
    const warnings = disarmPlantedGit([root], before, { maxDirs: 3 });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /too many folders/);
  });
});
