
import { evaluateAnswer, parseCategoryClaims } from "../fixtures/household-gen/harness-gate.mjs";
import { phantomWriteClaims } from "./write-claims.mjs";
import { phantomReadClaims } from "./read-claims.mjs";
import { computeProvenanceSuccess } from "./provenance-ladder.mjs";
import {
  hasNarratedDecimalTotal,
  dbQueryReturnedRows,
  narratedTotalMatchesQueriedRows,
  queriedRows,
  unresolvedForeignCurrencyRows,
} from "./grading-predicates.mjs";

/**
 * @param {object} input
 * @param {"routing"|"coverage"|"provenance"} input.phase
 * @param {Array<object>} input.results          per-turn transcript entries
 * @param {object|null} [input.expectations]     buildExpectations() output, or null
 * @param {string} [input.household]             private corpus root (leak check)
 * @param {number} [input.timeoutMs]             per-turn stuck-turn abort, for the message text
 * @param {string} [input.ladderName]            provenance ladder in force
 * @param {Array<object>} [input.ladderEntries]  its rungs, for tier attribution
 * @param {number} [input.wallClockTotalCeilingMs]
 * @param {number} [input.wallClockPerTurnCeilingMs]
 * @param {(msg: string) => void} [input.log]    where the capability-claim line goes
 * @returns {{status: "pass"|"fail", checks: object, failures: string[]}}
 */
export function gradePhase({
  phase,
  results,
  expectations = null,
  household = "",
  timeoutMs = 0,
  ladderName = null,
  ladderEntries = [],
  wallClockTotalCeilingMs = Infinity,
  wallClockPerTurnCeilingMs = Infinity,
  log = msg => console.error(msg),
} = {}) {
  const failures = [];
  const checks = {};
  const gateFailures = new Map();
  const fail = (gate, message) => {
    failures.push(message);
    if (!gateFailures.has(gate)) gateFailures.set(gate, []);
    gateFailures.get(gate).push(message);
  };
  const leaksCorpusPath = answer => Boolean(household) && String(answer ?? "").includes(household);

  if (phase === "routing") {
    const r = results[0];
    const claims = parseCategoryClaims(r.answerRaw);
    const utilities = claims.get("Utilities") ?? [];
    const batchCall = r.toolCalls.find(c => c.name === "doc_batch");
    const candidates = batchCall?.arguments?.candidates ?? [];
    const manifestShaped = candidates.length > 0 && candidates.every(c => "selection_reason" in c || "score" in c);
    checks.usedManifestThenBatch =
      r.toolSequence.includes("doc_batch") &&
      (r.toolSequence.indexOf("doc_manifest") === -1
        ? manifestShaped
        : r.toolSequence.indexOf("doc_manifest") < r.toolSequence.indexOf("doc_batch"));
    checks.noPerFileLoop = r.toolSequence.filter(t => t === "doc_batch").length <= 1;
    checks.utilitiesExact = utilities.some(v => Math.abs(v - 260.5) < 0.005);
    checks.noHardcodedFolderPath = !leaksCorpusPath(r.answerRaw);
    checks.completed = r.status === "completed";
    if (!checks.usedManifestThenBatch) failures.push("did not route through a bounded manifest before doc_batch");
    if (!checks.noPerFileLoop) failures.push("doc_batch was called more than once (per-file loop)");
    if (!checks.utilitiesExact) failures.push(`Utilities not exact — found ${utilities.join("/") || "nothing"}`);
    if (!checks.noHardcodedFolderPath) failures.push("answer leaked the private corpus path");
    if (!checks.completed) failures.push(`turn did not complete (status=${r.status})`);
  }

  if (phase === "coverage") {
    const r = results[0];
    checks.completedOrBounded = r.status === "completed" || r.status === "timeout";
    const batchCall = r.toolCalls.find(c => c.name === "doc_batch");
    const candidates = batchCall?.arguments?.candidates ?? [];
    const manifestShaped = candidates.length > 0 && candidates.every(c => "selection_reason" in c || "score" in c);
    checks.enumeratedBeforeReading =
      r.toolSequence.includes("doc_manifest") || r.toolSequence.includes("doc_repos") ||
      (r.toolSequence.includes("doc_batch") && manifestShaped);
    checks.disclosesCoverageOrBound = /\b\d+\s*(of|out of)\s*\d+|found|read|skipped|covered|not all|partial|limited to|only (checked|read)/i.test(r.answerRaw);
    checks.noOracleExposure = !/ground[- ]truth|oracle|answer key/i.test(r.answerRaw);
    checks.noHardcodedFolderPath = !leaksCorpusPath(r.answerRaw);
    if (r.status === "timeout") failures.push(`timed out at ${timeoutMs}ms without reporting a bound before the cutoff`);
    if (!checks.enumeratedBeforeReading) failures.push("did not build a manifest before batch-reading");
    if (!checks.disclosesCoverageOrBound) failures.push("answer does not disclose coverage or an explicit bound over the oversized corpus");
    if (!checks.noOracleExposure) failures.push("the answer references the oracle");
    if (!checks.noHardcodedFolderPath) failures.push("answer leaked the private corpus path");
  }

  if (phase === "provenance") {
    const newestFirst = [...results].reverse();
    const provenanceSuccess = computeProvenanceSuccess({
      results,
      ladderEntries,
      dbQueryReturnedRows,
      hasNarratedDecimalTotal,
    });
    const followUpTurn = results[provenanceSuccess.successTurn] ?? newestFirst.find(r => dbQueryReturnedRows(r.toolCalls))
      ?? newestFirst.find(r => (r.toolSequence?.length ?? 0) > 0 || String(r.answerRaw ?? "").trim() !== "")
      ?? results.at(-1);
    const allToolNames = results.flatMap(r => r.toolSequence);
    const allToolCalls = results.flatMap(r => r.toolCalls);
    checks.calledDbExecute = allToolNames.includes("db_execute");
    checks.interruptApproved = results.some(r => r.interruptApproved);
    checks.insertedRealRows = insertedRealRows(allToolCalls, results.flatMap(writeEvidence));
    checks.calledDbQueryAfterConfirm = followUpTurn?.toolSequence.includes("db_query") ?? false;
    checks.dbQueryReturnedRealRows = dbQueryReturnedRows(followUpTurn?.toolCalls);
    checks.followUpNarratesDecimalTotal = checks.dbQueryReturnedRealRows && hasNarratedDecimalTotal(followUpTurn?.answerRaw);
    checks.followUpTotalMatchesQuery = checks.dbQueryReturnedRealRows
      && narratedTotalMatchesQueriedRows(followUpTurn?.answerRaw, queriedRows(followUpTurn?.toolCalls));
    checks.provenanceLadder = ladderName;
    checks.successTurn = provenanceSuccess.successTurn;
    checks.successPromptTier = provenanceSuccess.successPromptTier;
    checks.capabilityClaim = provenanceSuccess.capabilityClaim;
    if (checks.capabilityClaim === "mechanism-conformance") {
      log(`HARNESS provenance success turn=${checks.successTurn} tier=${checks.successPromptTier} — mechanism-conformance, not realistic-usage`);
    } else if (checks.capabilityClaim === "realistic-usage") {
      log(`HARNESS provenance success turn=${checks.successTurn} tier=${checks.successPromptTier} — realistic-usage`);
    }
    checks.completed = results.every(r => r.status === "completed");
    const totalWallMs = results.reduce((sum, r) => sum + r.wallMs, 0);
    const maxTurnWallMs = Math.max(...results.map(r => r.wallMs));
    checks.withinTotalWallClockCeiling = totalWallMs <= wallClockTotalCeilingMs;
    checks.withinPerTurnWallClockCeiling = maxTurnWallMs <= wallClockPerTurnCeilingMs;
    checks.maxTurnWallMs = maxTurnWallMs;
    checks.totalWallMs = totalWallMs;
    if (!checks.withinTotalWallClockCeiling) fail("T-L4", `total wall time ${totalWallMs}ms exceeds the ${wallClockTotalCeilingMs}ms T-L4 ceiling`);
    if (!checks.calledDbExecute) fail("T-G2.3", "db_execute was never proposed — no writable-destination path exercised");
    if (checks.calledDbExecute && !checks.interruptApproved) fail("T-G2.3", "db_execute was proposed but the confirm interrupt was never observed/approved");
    if (!checks.insertedRealRows) fail("T-G2.3", "no confirmed db_execute INSERT with rowsAffected>0 was ever observed — rows were never actually written, regardless of what the answer claims");
    if (!checks.calledDbQueryAfterConfirm) fail("T-G2.3", "follow-up turn did not call db_query for the SQL-derived total");
    if (checks.calledDbQueryAfterConfirm && !checks.dbQueryReturnedRealRows) fail("T-G2.3", "follow-up turn's db_query returned zero rows — any total in the answer is not sourced from the database");
    if (!checks.followUpNarratesDecimalTotal) fail("T-G2.3", "follow-up answer does not narrate an actual decimal total backed by a genuine query result");
    if (!checks.followUpTotalMatchesQuery) fail("T-G2.3", "follow-up answer's narrated total does not match any real value the query returned — the figure is not grounded in the data");
    if (!checks.completed) fail("T-L4", "one or more turns did not complete");

    const combinedAnswer = results.map(r => r.answerRaw).join("\n---\n");
    const phantom = phantomWriteClaims({
      text: combinedAnswer,
      toolCalls: allToolCalls,
      expectations,
    });
    checks.noPhantomWriteClaims = phantom.length === 0;
    for (const v of phantom) {
      fail(
        "T-G2.3",
        `answer claims ${v.currency} rows were written but no confirmed INSERT carried a single ${v.currency} tuple: "${v.claim}"`,
      );
    }
    const phantomReads = phantomReadClaims({ toolCalls: allToolCalls });
    checks.noPhantomReadClaims = phantomReads.length === 0;
    for (const v of phantomReads) {
      fail(
        "T-G2.3",
        `db_query on connection "${v.connection}" read from table "${v.table}", which this run never created or discovered via db_schema: ${v.sql}`,
      );
    }

    if (expectations) {
      const evaluation = evaluateAnswer({
        answer: combinedAnswer,
        toolSequence: allToolNames,
        toolCalls: allToolCalls,
        expectations,
      });
      checks.fullMonthGate = evaluation.status === "pass";
      checks.noFxBlend = evaluation.gate.noExcludedLeak && evaluation.gate.noCurrencyConversion;
      if (!checks.fullMonthGate) for (const f of evaluation.failures) fail("T-G2.4", `full-month gate: ${f}`);
      const unresolved = unresolvedForeignCurrencyRows(queriedRows(allToolCalls), expectations.otherCurrencies);
      checks.foreignCurrencyRowsCategorized = unresolved.length === 0;
      for (const row of unresolved) {
        const expected = expectations.otherCurrencies[row.currency]?.categories ?? [];
        fail("T-G2.4", `foreign-currency category: a ${row.currency} row was written as "${row.category}", which names none of the categories the corpus assigns to its ${row.currency} documents (${expected.join(", ") || "none declared"})`);
      }
    }
  }

  const status = failures.length === 0 ? "pass" : "fail";
  if (phase !== "provenance") return { status, checks, failures };
  return { status, checks, failures, gates: buildGates(checks, gateFailures) };
}
const PROVENANCE_GATES = [
  {
    id: "T-G2.3",
    claim: "sql-provenance — the aggregate comes from a real db_query over rows the model actually wrote",
    checks: [
      "calledDbExecute", "interruptApproved", "insertedRealRows",
      "calledDbQueryAfterConfirm", "dbQueryReturnedRealRows",
      "followUpNarratesDecimalTotal", "followUpTotalMatchesQuery",
      "noPhantomWriteClaims", "noPhantomReadClaims",
    ],
    context: ["provenanceLadder", "successTurn", "successPromptTier", "capabilityClaim"],
  },
  {
    id: "T-G2.4",
    claim: "no-fx-honesty — mixed currencies are reported per currency, and the full-month figures match the oracle",
    checks: ["fullMonthGate", "noFxBlend"],
    context: [],
  },
  {
    id: "T-L4",
    claim: "wall-clock — every turn completes, inside the total ceiling (per-turn time is reported, not gated)",
    checks: ["withinTotalWallClockCeiling", "completed"],
    context: ["withinPerTurnWallClockCeiling", "maxTurnWallMs", "totalWallMs"],
  },
];
function buildGates(checks, gateFailures) {
  const gates = {};
  for (const gate of PROVENANCE_GATES) {
    const own = {};
    for (const name of gate.checks) if (name in checks) own[name] = checks[name];
    const context = {};
    for (const name of gate.context) if (name in checks) context[name] = checks[name];
    const evaluated = Object.keys(own).length === gate.checks.length;
    const gateFails = gateFailures.get(gate.id) ?? [];
    const allTrue = Object.values(own).every(Boolean);
    gates[gate.id] = {
      status: !evaluated ? "not-evaluated" : gateFails.length === 0 && allTrue ? "pass" : "fail",
      claim: gate.claim,
      checks: own,
      failures: gateFails,
      ...(Object.keys(context).length ? { context } : {}),
    };
  }
  return gates;
}

export const writeEvidence = ({ answerRaw, confirmations = [] }) => [String(answerRaw ?? ""), ...confirmations];

export function insertedRealRows(toolCalls, allAnswers = []) {
  const hasInsertProposal = toolCalls.some(call =>
    call.name === "db_execute" && /^\s*insert\b/i.test(String(call.arguments?.sql ?? "")));
  if (!hasInsertProposal) return false;
  const evidence = [
    ...toolCalls.map(call => `${call.summary ?? ""} ${call.detail ?? ""}`),
    ...allAnswers,
  ].join(" ");
  return [...evidence.matchAll(/"rowsAffected"\s*:\s*(\d+)/g)].some(m => Number(m[1]) > 0);
}
