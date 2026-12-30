import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { homedir } from "node:os";
import { isInside, expandTilde } from "../../../lib/routes/paths.js";

describe("expandTilde — win32 separator", () => {
  test("expands ~ followed by a backslash", () => assert.equal(expandTilde("~\\projects"), `${homedir()}\\projects`));
});

describe("isInside — posix", () => {
  const p = path.posix;
  const cases = [
    ["/a", "/a", true, "the root itself"],
    ["/a/b/c.txt", "/a", true, "nested file"],
    ["/a/..foo", "/a", true, "a name that starts with two dots is still inside"],
    ["/a-evil/x", "/a", false, "sibling that shares the prefix"],
    ["/b", "/a", false, "other folder"],
    ["/a/../b", "/a", false, ".. escape"],
    ["/", "/a", false, "parent of the root"],
  ];
  for (const [real, root, want, why] of cases) {
    test(`${why}: ${real} in ${root} → ${want}`, () => assert.equal(isInside(real, root, p), want));
  }
});

describe("isInside — win32 (#528)", () => {
  const w = path.win32;
  const cases = [
    ["C:\\a", "C:\\a", true, "the root itself"],
    ["C:\\a\\b", "C:\\a", true, "nested"],
    ["c:\\a\\b", "C:\\a", true, "drive letter case"],
    ["C:\\A\\b", "C:\\a", true, "folder case (NTFS is case-insensitive)"],
    ["C:/a/b", "C:\\a", true, "mixed separators"],
    ["C:\\a-evil\\x", "C:\\a", false, "sibling prefix"],
    ["D:\\a\\b", "C:\\a", false, "other drive"],
    ["\\\\server\\share\\x", "C:\\a", false, "UNC path"],
    ["C:\\a\\..\\b", "C:\\a", false, ".. escape"],
  ];
  for (const [real, root, want, why] of cases) {
    test(`${why}: ${real} in ${root} → ${want}`, () => assert.equal(isInside(real, root, w), want));
  }
});
