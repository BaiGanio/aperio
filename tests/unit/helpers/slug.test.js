import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify, stampedFileName } from "../../../lib/helpers/slug.js";

test("slugify lowercases, joins words with one dash and trims the edges", () => {
  assert.equal(slugify("  Hello, World!  "), "hello-world");
});

test("slugify cuts at the given length", () => {
  assert.equal(slugify("a".repeat(100)).length, 40);
  assert.equal(slugify("a".repeat(100), 64).length, 64);
});

test("slugify gives an empty string for text with no letters or digits", () => {
  assert.equal(slugify("!!!"), "");
  assert.equal(slugify(undefined), "");
});

test("stampedFileName puts prefix, time and slug in a markdown name", () => {
  assert.match(stampedFileName("aperio-handoff", "Fix the bug", "session"), /^aperio-handoff-\d{4}-\d{2}-\d{2}T[\d-]+Z-fix-the-bug\.md$/);
});

test("stampedFileName uses the fallback when the text has no slug", () => {
  assert.match(stampedFileName("aperio-roundtable", "???", "discussion"), /-discussion\.md$/);
});
