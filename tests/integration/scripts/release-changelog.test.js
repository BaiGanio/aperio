import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { releaseChangelog } from "../../../scripts/release-changelog.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const OLD = "## [1.0.0] — 2027-01-01\n\n### Fixed\n- old\n";
const changelog = (notes) => `# Changelog\n\n## Unreleased\n\n${notes}\n${OLD}`;
const RELEASE = { version: "1.1.0", date: "2027-01-02", bump: "minor", commits: "- from a commit\n" };

test("written notes become the release, without the commit titles", () => {
  assert.equal(
    releaseChangelog(changelog("### Added\n- written by hand\n"), RELEASE),
    `# Changelog\n\n## Unreleased\n\n## [1.1.0] — 2027-01-02\n\n### Added\n- written by hand\n\n${OLD}`,
  );
});

test("without written notes the commit titles are used, in the section of the bump", () => {
  for (const [bump, section] of [["major", "Changed"], ["minor", "Added"], ["patch", "Fixed"]]) {
    assert.match(releaseChangelog(changelog(""), { ...RELEASE, bump }), new RegExp(`2027-01-02\\n\\n### ${section}\\n- from a commit\\n\\n## \\[1\\.0\\.0\\]`));
  }
  assert.match(releaseChangelog(changelog("### Added\n"), RELEASE), /### Added\n- from a commit/);
});

test("a breaking commit is never lost, and is not written two times", () => {
  const release = { ...RELEASE, bump: "major", commits: "- **BREAKING:** move the data\n- other" };
  assert.match(releaseChangelog(changelog("### Added\n- by hand\n"), release), /### Changed\n- \*\*BREAKING:\*\* move the data\n\n### Added\n- by hand/);
  assert.equal(releaseChangelog(changelog("### Changed\n- **BREAKING:** by hand\n"), release).match(/BREAKING/g).length, 1);
});

test("special characters stay, and a second release starts empty", () => {
  const once = releaseChangelog(changelog("- costs $& and \\1\n"), RELEASE);
  assert.ok(once.includes("- costs $& and \\1"));
  assert.match(releaseChangelog(once, { ...RELEASE, version: "1.2.0" }), /## \[1\.2\.0\] — 2027-01-02\n\n### Added\n- from a commit\n\n## \[1\.1\.0\]/);
});

test("a changelog without the Unreleased heading stops the release", () => {
  assert.throws(() => releaseChangelog(OLD, RELEASE), /no '## Unreleased' heading/);
});

test("the command that the workflow runs changes CHANGELOG.md, and fails on a bad file", () => {
  assert.match(readFileSync(join(ROOT, ".github/workflows/cd.release.yml"), "utf8"), /run: node scripts\/release-changelog\.js "\$RUNNER_TEMP\/release-notes\.md"/);
  const cwd = mkdtempSync(join(tmpdir(), "aperio-changelog-"));
  writeFileSync(join(cwd, "notes.md"), RELEASE.commits);
  const run = () => spawnSync(process.execPath, [join(ROOT, "scripts/release-changelog.js"), "notes.md"], { cwd, encoding: "utf8", env: { ...process.env, NEW_V: "1.1.0", BUMP: "minor" } });
  writeFileSync(join(cwd, "CHANGELOG.md"), changelog(""));
  assert.equal(run().status, 0);
  assert.match(readFileSync(join(cwd, "CHANGELOG.md"), "utf8"), /## \[1\.1\.0\]/);
  writeFileSync(join(cwd, "CHANGELOG.md"), OLD);
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /::error::no '## Unreleased' heading/);
});

test("the real changelog can be released", () => {
  assert.match(releaseChangelog(readFileSync(join(ROOT, "CHANGELOG.md"), "utf8"), RELEASE), /## Unreleased\n\n## \[1\.1\.0\] — 2027-01-02/);
});
