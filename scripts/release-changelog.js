#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { isMainModule } from "../lib/helpers/mainModule.js";

const UNRELEASED = /^## \[?Unreleased\]?[ \t]*$/m;
const SECTIONS = { major: "### Changed", minor: "### Added", patch: "### Fixed" };
const BREAKING = "**BREAKING:**";

function releaseNotes(written, commits, bump) {
  if (!/^[-*] /m.test(written)) return `${SECTIONS[bump] ?? SECTIONS.patch}\n${commits || "- (no conventional-commit subjects in range)"}`;
  const breaking = commits.split("\n").filter((line) => line.startsWith(`- ${BREAKING}`));
  if (!breaking.length || written.includes(BREAKING)) return written;
  return `${SECTIONS.major}\n${breaking.join("\n")}\n\n${written}`;
}

export function releaseChangelog(content, { version, date, bump, commits = "" }) {
  const heading = UNRELEASED.exec(content);
  if (!heading) throw new Error("no '## Unreleased' heading in CHANGELOG.md");
  const start = heading.index + heading[0].length;
  const length = content.slice(start).search(/^## /m);
  const end = length < 0 ? content.length : start + length;
  const notes = releaseNotes(content.slice(start, end).trim(), commits.trim(), bump);
  return `${content.slice(0, start)}\n\n## [${version}] — ${date}\n\n${notes}\n\n${content.slice(end)}`.trimEnd() + "\n";
}

function main([notesFile]) {
  const { NEW_V: version, BUMP: bump } = process.env;
  if (!version || !notesFile) throw new Error("usage: NEW_V=1.2.3 BUMP=minor release-changelog.js <notes-file>");
  const date = new Date().toISOString().slice(0, 10);
  const commits = readFileSync(notesFile, "utf8");
  writeFileSync("CHANGELOG.md", releaseChangelog(readFileSync("CHANGELOG.md", "utf8"), { version, date, bump, commits }));
  console.log(`✅ CHANGELOG entry added for v${version}`);
}

if (isMainModule(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
