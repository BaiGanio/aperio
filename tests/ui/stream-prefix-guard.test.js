// T3.3 - ported as is from v1 tests/unit/public/stream-prefix-guard.test.js (archive/v1-final).
// v2 change: an ES module export instead of a global.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importPublic } from './ui-helpers.js';

let shouldHoldLeadingContent;
before(async () => ({ shouldHoldLeadingContent } = await importPublic('lib/stream-prefix-guard.js')));

test('holds a short prefix until it can be classified', () => {
  assert.equal(shouldHoldLeadingContent('Here is the result'), true);
  assert.equal(shouldHoldLeadingContent('Here is the result you requested, with enough text to stream safely.'), false);
});

test('releases ordinary content as soon as the first line is complete', () => {
  assert.equal(shouldHoldLeadingContent('Here is the result:\n- first item'), false);
});

test('holds markup, narrated calls, and bare snake-case tool lines', () => {
  assert.equal(shouldHoldLeadingContent('<execute_tool>\nname=recall'), true);
  assert.equal(shouldHoldLeadingContent('Calling fetch_github_issue for the URL.'), true);
  assert.equal(shouldHoldLeadingContent('run_shell\nfetch_url https://example.com'), true);
});

test('does not hold normal prose that merely starts with a snake-case name', () => {
  assert.equal(shouldHoldLeadingContent('run_shell is disabled unless shell access is enabled.\n'), false);
});
