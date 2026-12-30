// Unit tests for provenance-ladder.mjs — the pure ladder-selection and
// success/capability-grading logic used by document-intelligence-skill-
// harness.mjs's provenance phase (T-G2.3). Run directly, same pattern as
// tests/fixtures/household-gen/harness-gate.test.mjs:
//
//   node --test "trash/plans/document-intelligence-epic/llamacpp-latency/provenance-ladder.test.mjs"
//
// Not part of the main `npm test` glob (tests/unit|integration|e2e|harness
// only) — this harness is a manual/isolated diagnostic on the developer's
// own hardware, not a CI assertion, matching the rest of this directory.

import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROVENANCE_LADDERS,
  DEFAULT_PROVENANCE_LADDER,
  resolveLadder,
  capabilityClaimForTier,
  computeProvenanceSuccess,
  nextFollowUp,
  SAVE_CONSENT,
} from "./provenance-ladder.mjs";

test("resolveLadder defaults to mechanism when unset", () => {
  const { name, entries } = resolveLadder(undefined);
  assert.equal(name, "mechanism");
  assert.equal(entries, PROVENANCE_LADDERS.mechanism);
  assert.equal(DEFAULT_PROVENANCE_LADDER, "mechanism");
});

test("resolveLadder accepts natural, case-insensitively", () => {
  const { name, entries } = resolveLadder("Natural");
  assert.equal(name, "natural");
  assert.equal(entries, PROVENANCE_LADDERS.natural);
});

test("resolveLadder throws loudly on an unrecognized value, not a silent fallback", () => {
  assert.throws(() => resolveLadder("mechanisms"), /DOCINT_PROVENANCE_LADDER must be one of/);
});

test("the first plain question says where to save, and no question dictates a command", () => {
  assert.match(PROVENANCE_LADDERS.natural[0].text, /`extraction` database, in a table named `payments`/);
  for (const entry of PROVENANCE_LADDERS.natural) {
    assert.doesNotMatch(entry.text, /\bSQL\b|\bquery\b|\bGROUP BY\b|\bSUM\b|\bINSERT\b|\bSELECT\b/i, entry.text);
    assert.equal(entry.tier, "natural");
  }
});

test("the mechanism ladder's later rungs dictate literal SQL; earlier ones don't", () => {
  const tiers = PROVENANCE_LADDERS.mechanism.map(e => e.tier);
  assert.equal(tiers[0], "opening");
  assert.ok(tiers.slice(1, 3).every(t => t === "named-mechanism"));
  assert.ok(tiers.slice(3).every(t => t === "dictated-sql"));
  const firstDictated = PROVENANCE_LADDERS.mechanism.find(e => e.tier === "dictated-sql");
  assert.match(firstDictated.text, /SELECT .* GROUP BY/);
});

test("capabilityClaimForTier: only dictated-sql counts as mechanism-conformance", () => {
  assert.equal(capabilityClaimForTier("dictated-sql"), "mechanism-conformance");
  assert.equal(capabilityClaimForTier("opening"), "realistic-usage");
  assert.equal(capabilityClaimForTier("named-mechanism"), "realistic-usage");
  assert.equal(capabilityClaimForTier("natural"), "realistic-usage");
});

function turn({ status = "completed", toolSequence = [], toolCalls = [], answerRaw = "", prompt } = {}) {
  return { prompt, status, toolSequence, toolCalls, answerRaw };
}

const alwaysReturnedRows = () => true;
const alwaysNarratesTotal = () => true;
const neverReturnedRows = () => false;
const neverNarratesTotal = () => false;

test("computeProvenanceSuccess: no success when the last turn never called db_query", () => {
  const results = [turn(), turn({ toolSequence: [] })];
  const out = computeProvenanceSuccess({
    results,
    ladderEntries: PROVENANCE_LADDERS.mechanism,
    dbQueryReturnedRows: alwaysReturnedRows,
    hasNarratedDecimalTotal: alwaysNarratesTotal,
  });
  assert.deepEqual(out, { successTurn: null, successPromptTier: null, capabilityClaim: null });
});

test("computeProvenanceSuccess: no success when db_query returned no rows, even with a decimal-shaped answer", () => {
  const results = [turn({ toolSequence: ["db_query"] })];
  const out = computeProvenanceSuccess({
    results,
    ladderEntries: PROVENANCE_LADDERS.mechanism,
    dbQueryReturnedRows: neverReturnedRows,
    hasNarratedDecimalTotal: alwaysNarratesTotal,
  });
  assert.equal(out.successTurn, null);
});

test("computeProvenanceSuccess: success on turn 0 (opening) reports realistic-usage", () => {
  const results = [turn({ toolSequence: ["db_query"] })];
  const out = computeProvenanceSuccess({
    results,
    ladderEntries: PROVENANCE_LADDERS.mechanism,
    dbQueryReturnedRows: alwaysReturnedRows,
    hasNarratedDecimalTotal: alwaysNarratesTotal,
  });
  assert.deepEqual(out, { successTurn: 0, successPromptTier: "opening", capabilityClaim: "realistic-usage" });
});

test("computeProvenanceSuccess: success on a dictated-sql rung (turn 3) reports mechanism-conformance", () => {
  const results = [turn(), turn(), turn(), turn({ toolSequence: ["db_query"] })];
  const out = computeProvenanceSuccess({
    results,
    ladderEntries: PROVENANCE_LADDERS.mechanism,
    dbQueryReturnedRows: alwaysReturnedRows,
    hasNarratedDecimalTotal: alwaysNarratesTotal,
  });
  assert.deepEqual(out, { successTurn: 3, successPromptTier: "dictated-sql", capabilityClaim: "mechanism-conformance" });
});

test("computeProvenanceSuccess: natural ladder always reports realistic-usage on success, at any turn", () => {
  const results = [turn(), turn(), turn(), turn({ toolSequence: ["db_query"] })];
  const out = computeProvenanceSuccess({
    results,
    ladderEntries: PROVENANCE_LADDERS.natural,
    dbQueryReturnedRows: alwaysReturnedRows,
    hasNarratedDecimalTotal: alwaysNarratesTotal,
  });
  assert.deepEqual(out, { successTurn: 3, successPromptTier: "natural", capabilityClaim: "realistic-usage" });
});

test("computeProvenanceSuccess: a raw tool ack (no real narration) is not success", () => {
  const results = [turn({ toolSequence: ["db_query"] })];
  const out = computeProvenanceSuccess({
    results,
    ladderEntries: PROVENANCE_LADDERS.mechanism,
    dbQueryReturnedRows: alwaysReturnedRows,
    hasNarratedDecimalTotal: neverNarratesTotal,
  });
  assert.equal(out.successTurn, null);
});

const natural = PROVENANCE_LADDERS.natural;
const ask = (turns, rowsSaved = false) => nextFollowUp({ turns, ladderEntries: natural, rowsSaved });

test("the user says yes when the model offers to save", () => {
  for (const answer of [
    "Want me to save this breakdown as a memory or a file?",
    "If you want it to persist, say the word and I'll save it now.",
    "Искаш ли да го запазя?",
  ]) assert.equal(ask([turn({ prompt: natural[0].text, answerRaw: answer })]), SAVE_CONSENT.text, answer);
});

test("the test never talks about a saved table before rows are saved", () => {
  const turns = [turn({ prompt: natural[0].text, answerRaw: "Total: 696.84 BGN." })];
  assert.equal(ask(turns), natural[1].text);
  turns.push(turn({ prompt: natural[1].text, answerRaw: "No." }));
  assert.equal(ask(turns), null);
  assert.equal(ask(turns, true), natural[2].text);
});

test("the questions always end, with at most two yes answers", () => {
  for (const rowsSaved of [false, true]) {
    const turns = [turn({ prompt: natural[0].text, answerRaw: "Want me to save it?" })];
    for (let i = 0; i < 20; i++) {
      const next = ask(turns, rowsSaved);
      if (!next) break;
      turns.push(turn({ prompt: next, answerRaw: "Want me to save it?" }));
    }
    assert.ok(turns.length <= natural.length + 2);
    assert.ok(turns.filter(t => t.prompt === SAVE_CONSENT.text).length <= 2);
  }
});

test("success right after a yes counts as realistic usage", () => {
  const out = computeProvenanceSuccess({
    results: [turn(), turn({ prompt: SAVE_CONSENT.text, toolSequence: ["db_query"] })],
    ladderEntries: PROVENANCE_LADDERS.mechanism,
    dbQueryReturnedRows: alwaysReturnedRows,
    hasNarratedDecimalTotal: alwaysNarratesTotal,
  });
  assert.equal(out.capabilityClaim, "realistic-usage");
});
