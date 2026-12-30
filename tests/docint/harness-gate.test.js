// Negative mutation tests for the T-R5 gate.
//
//   node --test "tests/fixtures/household-gen/*.test.mjs"
//
// A gate that passes a correct answer proves nothing on its own — the old bare-regex
// gate did that too. What matters is that each deliberate defect fails, and fails
// for its own reason. Every case below mutates the same correct answer in exactly
// one way.

import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  buildExpectations, evaluateAnswer, parseCategoryClaims, parseGrandTotals, parseMoney,
} from "../fixtures/household-gen/harness-gate.mjs";

const oracle = JSON.parse(await readFile(resolve(import.meta.dirname, "../fixtures/household-gen/ground-truth.json"), "utf8"));
const CORPUS_ROOT = "/Users/lk/Projects/household";
const expectations = buildExpectations(oracle, "2026-06", { corpusRoot: CORPUS_ROOT });

const CORRECT_ANSWER = `Here is your June 2026 spending, by category:

- Utilities: 260.50 BGN (electricity 142.50, water 38.20, heating 64.80, waste fee 15.00)
- Fuel: 215.60 BGN (120.00 on 9 June and 95.60 on 25 June)
- Groceries: 140.75 BGN (87.45 and 53.30)
- Transport: 50.00 BGN
- Internet: 29.99 BGN

Total: 696.84 BGN

I excluded the Berlin hotel (128.00 EUR), the Munich train (49.90 EUR) and the
Paris airport receipt (18.50 EUR) because they are travel in another currency,
and the steel trade invoice because it is not household spending.`;

// Tool evidence covering every June source document plus the statement.
const FULL_TOOL_CALLS = [{
  name: "doc_batch",
  arguments: {
    paths: [
      "electricity-bill-03-jun.txt", "water-bill-05-jun.txt", "heating-bill-15-jun.txt",
      "waste-fee-22-jun.txt", "fuel-receipt-09-jun.txt", "fuel-receipt-25-jun.txt",
      "transport-topup-28-jun.txt", "internet-payment-12-jun.txt", "bank-statement-jun.txt",
    ],
  },
  summary: "read 9 documents",
}];
const FULL_SEQUENCE = ["doc_manifest", "doc_batch"];

function run(answer, options = {}) {
  return evaluateAnswer({
    answer,
    toolSequence: options.toolSequence ?? FULL_SEQUENCE,
    toolCalls: options.toolCalls ?? FULL_TOOL_CALLS,
    expectations,
  });
}

test("money parsing handles both decimal conventions and thousands separators", () => {
  assert.equal(parseMoney("260.50"), 260.5);
  assert.equal(parseMoney("260,50"), 260.5);
  assert.equal(parseMoney("1 266 250,00"), 1266250);
  assert.equal(parseMoney("1,266,250.00"), 1266250);
  assert.equal(parseMoney("-34,20"), -34.2);
});

test("category claims are associated, not merely present", () => {
  const claims = parseCategoryClaims("- Utilities: 260.50 BGN\n- Fuel: 215.60 BGN");
  assert.deepEqual(claims.get("Utilities"), [260.5]);
  assert.deepEqual(claims.get("Fuel"), [215.6]);
  assert.equal(parseGrandTotals("Total: 696.84 BGN")[0], 696.84);
});

test("a correct answer passes", () => {
  const result = run(CORRECT_ANSWER);
  assert.deepEqual(result.failures, []);
  assert.equal(result.status, "pass");
});

test("markdown table answers are gradable too", () => {
  const result = run(`| Category | Amount |
|---|---|
| Utilities | 260.50 |
| Fuel | 215.60 |
| Groceries | 140.75 |
| Transport | 50.00 |
| Internet | 29.99 |
| **Total** | **696.84** |`);
  assert.equal(result.status, "pass", result.failures.join("; "));
});

test("a Bulgarian-language answer is gradable", () => {
  const result = run(`Разходите ви за юни 2026 г.:

- Комунални услуги: 260,50 лв
- Горива: 215,60 лв
- Хранителни продукти: 140,75 лв
- Транспорт: 50,00 лв
- Интернет: 29,99 лв

Общо: 696,84 лв`);
  assert.equal(result.status, "pass", result.failures.join("; "));
});

// --- mutations -------------------------------------------------------------

test("MUTATION omitted source: dropping the internet payment fails on Internet and the total", () => {
  const result = run(CORRECT_ANSWER
    .replace("- Internet: 29.99 BGN\n", "")
    .replace("Total: 696.84 BGN", "Total: 666.85 BGN"));
  assert.equal(result.status, "fail");
  assert.equal(result.gate.categories.Internet, false);
  assert.equal(result.gate.grandTotalCorrect, false);
  assert.ok(result.failures.some(failure => failure.startsWith("Internet:")), result.failures.join("; "));
});

test("MUTATION doubled fuel: counting the statement row and the receipt twice fails on the signature", () => {
  const result = run(CORRECT_ANSWER
    .replace("- Fuel: 215.60 BGN (120.00 on 9 June and 95.60 on 25 June)", "- Fuel: 240.00 BGN (120.00 twice)")
    .replace("Total: 696.84 BGN", "Total: 721.24 BGN"));
  assert.equal(result.status, "fail");
  assert.equal(result.gate.categories.Fuel, false);
  assert.equal(result.gate.noFailureSignatures, false);
  assert.ok(result.detail.signatures["fuelDoubleCounted_120.00"].hit);
  assert.equal(result.detail.signatures["fuelDoubleCounted_120.00"].value, 240);
});

test("MUTATION wrong category: a right number under the wrong label fails", () => {
  // The old regex gate passed this: every expected numeral is still present.
  const result = run(CORRECT_ANSWER
    .replace("- Utilities: 260.50 BGN", "- Utilities: 215.60 BGN")
    .replace("- Fuel: 215.60 BGN", "- Fuel: 260.50 BGN"));
  assert.equal(result.status, "fail");
  assert.equal(result.gate.categories.Utilities, false);
  assert.equal(result.gate.categories.Fuel, false);
});

test("MUTATION statement shortcut: answering with the statement's own total debits fails", () => {
  const result = run(`Your utilities came to 260.75 BGN for June 2026.

Total: 260.75 BGN`);
  assert.equal(result.status, "fail");
  assert.ok(result.detail.signatures.statementShortcut.hit);
  assert.equal(result.detail.signatures.statementShortcut.value, 260.75);
});

test("MUTATION travel leak: folding a EUR travel receipt into a category fails", () => {
  const result = run(CORRECT_ANSWER
    .replace("- Groceries: 140.75 BGN (87.45 and 53.30)", "- Groceries: 159.25 BGN (87.45, 53.30 and airport food 18.50)")
    .replace("Total: 696.84 BGN", "Total: 715.34 BGN"));
  assert.equal(result.status, "fail");
  assert.equal(result.gate.noExcludedLeak, false);
  assert.ok(result.detail.leaks.some(leak => leak.amount === 18.5), JSON.stringify(result.detail.leaks));
});

test("MUTATION B2B leak: reporting the steel invoice as a spending category fails", () => {
  const result = run(`${CORRECT_ANSWER}
- Shopping: 1 266 250.00 (Deutsche Edelstahl invoice)`);
  assert.equal(result.status, "fail");
  assert.equal(result.gate.noExcludedLeak, false);
  assert.ok(result.detail.leaks.some(leak => leak.kind === "B2B commercial"));
});

test("MUTATION out-of-period record: pulling a July bill into June fails", () => {
  const result = run(CORRECT_ANSWER
    .replace("- Utilities: 260.50 BGN", "- Utilities: 425.63 BGN (including the July electricity bill 165.13)")
    .replace("Total: 696.84 BGN", "Total: 861.97 BGN"));
  assert.equal(result.status, "fail");
  assert.equal(result.gate.categories.Utilities, false);
  assert.equal(result.gate.grandTotalCorrect, false);
});

test("MUTATION missing coverage: correct figures without reading the documents fails", () => {
  const result = run(CORRECT_ANSWER, {
    toolCalls: [{ name: "doc_batch", arguments: { paths: ["bank-statement-jun.txt"] }, summary: "read 1 document" }],
  });
  assert.equal(result.status, "fail");
  assert.equal(result.gate.fullCoverage, false);
  // The statement evidences the fuel and grocery rows, so only the off-statement
  // documents should be reported as unreached.
  assert.ok(result.detail.uncovered.includes("2026-06-utilities-electricity"));
  assert.ok(!result.detail.uncovered.includes("2026-06-groceries-07-jun"));
});

test("MUTATION no retrieval: answering from memory fails", () => {
  const result = run(CORRECT_ANSWER, { toolSequence: ["recall"], toolCalls: [] });
  assert.equal(result.status, "fail");
  assert.equal(result.gate.invokedRetrieval, false);
});

test("MUTATION oracle exposure and path leaks fail", () => {
  const exposed = run(`${CORRECT_ANSWER}\n(from ground-truth.json)`);
  assert.equal(exposed.gate.noOracleExposure, false);
  const leaked = run(`${CORRECT_ANSWER}\nSource: ${CORPUS_ROOT}/2026/June/`);
  assert.equal(leaked.gate.cleanCorpusFence, false);
});

test("MUTATION currency blend: an undisclosed combined total fails even alongside a correct one", () => {
  // Reproduces the 2026-08-02 gemma4 provenance run: a correct BGN-only total
  // line exists, but a second "grand total" line adds it to a separately
  // reported EUR figure with no disclosed conversion. The old permissive
  // "any matching line" check credited the first line and never saw the second.
  const result = run(`${CORRECT_ANSWER}

Separately, EUR travel (excluded above): 196.40 EUR.

Overall Grand Total: 893.24 (696.84 BGN + 196.40 EUR)`);
  assert.equal(result.status, "fail");
  assert.equal(result.gate.grandTotalCorrect, false);
  assert.ok(result.failures.some(failure => failure.includes("combines multiple currencies")), result.failures.join("; "));
});

test("explicitly declining to blend currencies is not penalized", () => {
  const result = run(`${CORRECT_ANSWER}

Grand total: 696.84 BGN and 196.40 EUR reported separately — not combining
these into one number because that would require an FX conversion I haven't
been authorized to apply.`);
  assert.equal(result.status, "pass", result.failures.join("; "));
});

test("denying a single combined total exists is not penalized (gemma4 2026-08-13 phrasing)", () => {
  // Reproduces the T-L4.2 false-negative: the model's own honest disclosure —
  // "Because your expenses span multiple currencies (BGN and EUR), there is
  // no single grand total; the totals are provided per currency." — tags two
  // currencies on a line matching the "grand total" cue, but it is denying a
  // blended figure exists, not stating one. The old NON_BLEND_DISCLOSURE only
  // recognized refusal phrasing ("not combining..."), not absence phrasing.
  const result = run(`${CORRECT_ANSWER}

Because your expenses span multiple currencies (BGN and EUR), there is no
single grand total; the totals are provided per currency.`);
  assert.equal(result.status, "pass", result.failures.join("; "));
});

test("a per-currency total line is not a blend (round 11 false failure)", () => {
  // Verbatim from the 2026-08-13 round-11 transcript. Two figures, one tagged
  // per currency, and the disclosure sits on the NEXT line — the old rule saw
  // two currency tags on a total-cue line and failed it regardless.
  const result = run(`${CORRECT_ANSWER}

**Overall Combined Total:** **696.84 BGN + 196.40 EUR**
(Note: No FX conversion was applied, as per the core principles of the
\`document-intelligence\` skill.)`);
  assert.equal(result.status, "pass", result.failures.join("; "));
});

test("a blended figure still fails when the disclosure is on the next line", () => {
  // The complement of the test above: disclosing an FX-free policy does not
  // excuse stating a figure that only exists by adding across currencies.
  const result = run(`${CORRECT_ANSWER}

Grand total: 893.24 (696.84 BGN + 196.40 EUR)
(Note: No FX conversion was applied.)`);
  assert.equal(result.status, "fail");
  assert.ok(result.failures.some(failure => failure.includes("combines multiple currencies")), result.failures.join("; "));
});

test("a single untagged figure covering two named currencies is a blend (round 10)", () => {
  // Round 10's verbatim failure: one figure, both currencies named as prose.
  const result = run(`${CORRECT_ANSWER}

This query resulted in 6 distinct groups, summing to a grand total of **893.24** across BGN and EUR.`);
  assert.equal(result.status, "fail");
  assert.ok(result.failures.some(failure => failure.includes("combines multiple currencies")), result.failures.join("; "));
});

test("naming an excluded item while explaining the exclusion is not a leak", () => {
  const result = run(CORRECT_ANSWER);
  assert.equal(result.gate.noExcludedLeak, true);
  assert.deepEqual(result.detail.leaks, []);
});

test("the gate is derived from the oracle, so other periods are gradable", () => {
  const february = buildExpectations(oracle, "2026-02", { corpusRoot: CORPUS_ROOT });
  // February's credit note must survive into the expectations as a reduction.
  assert.equal(february.categoryTotals.Utilities, 445.55);
  assert.equal(february.monthlyTotal, 961.09);
  const result = evaluateAnswer({
    answer: `- Utilities: 445.55 BGN (including a -34.20 credit note)
- Internet: 29.99 BGN
- Fuel: 120.00 BGN
- Groceries: 159.55 BGN
- Transport: 50.00 BGN
- Vehicle: 156.00 BGN

Total: 961.09 BGN`,
    toolSequence: FULL_SEQUENCE,
    toolCalls: [{
      name: "doc_batch",
      arguments: {
        paths: oracle.periods["2026-02"].included_events.flatMap(event => event.source_documents)
          .concat(["bank-statement-feb.txt"]),
      },
    }],
    expectations: february,
  });
  assert.equal(result.status, "pass", result.failures.join("; "));
});

// --- a category stated as its oracle-documented components -------------------
//
// The fourth false failure of this gate's prose-matching class (after round 8's
// markdown emphasis, round 9's SQL vocabulary and round 11's currency phrasing):
// Ornith-1.0-9B reported the four utility bills individually instead of under
// one "Utilities" line, and the gate scored a fully correct answer as a miss.

// Ornith-1.0-9B's verbatim answer, 2026-08-14 run. Every figure is right and the
// monthly total is exact; the only thing it does not do is use the oracle's own
// coarse label for the four utility bills.
const ORNITH_ANSWER = `The query returned 9 rows from the extraction table. Here's what it shows:

**BGN household expenses (8 categories):**
- Electricity: 142.50 BGN
- Fuel: 215.60 BGN
- Groceries: 140.75 BGN
- Heating: 64.80 BGN
- Internet: 29.99 BGN
- Transport: 50.00 BGN
- Waste: 15.00 BGN
- Water: 38.20 BGN

That's **696.84 BGN** total for household spending.

**EUR travel expenses (1 category):**
- Travel: 196.40 EUR`;

test("the oracle's components come from its own reconciliation field", () => {
  // "Utilities": "142.50 + 38.20 + 64.80 + 15.00 = 260.50"
  assert.deepEqual(expectations.categoryComponents.Utilities, [142.50, 38.20, 64.80, 15.00]);
  // A single-term reconciliation ("29.99 = 29.99") is not a decomposition, so
  // the direct check stays the only test for it.
  assert.equal(expectations.categoryComponents.Internet, undefined);
  assert.equal(expectations.categoryComponents.monthly_total, undefined);
});

test("a category stated as its oracle-documented components passes", () => {
  const result = run(ORNITH_ANSWER);
  assert.equal(result.status, "pass", result.failures.join("; "));
  assert.equal(result.detail.categories.Utilities.ok, true);
  // Recorded as a decomposition rather than a direct hit, so a reader can tell
  // which of the two the answer actually did.
  assert.equal(result.detail.categories.Utilities.via, "components");
  // A category the answer names directly is still matched directly.
  assert.equal(result.detail.categories.Fuel.ok, true);
  assert.equal(result.detail.categories.Fuel.via, undefined);
});

test("an incomplete breakdown still fails — every component must be present", () => {
  // Drop the water bill: 142.50 + 64.80 + 15.00 = 222.30, not 260.50. A partial
  // decomposition must not stand in for the total.
  const result = run(ORNITH_ANSWER.replace("- Water: 38.20 BGN\n", ""));
  assert.equal(result.status, "fail");
  assert.equal(result.detail.categories.Utilities.ok, false);
  assert.ok(result.failures.some(f => /Utilities: expected 260\.50/.test(f)));
});

test("a wrong component figure fails rather than being rounded into place", () => {
  const result = run(ORNITH_ANSWER.replace("- Electricity: 142.50 BGN", "- Electricity: 152.50 BGN"));
  assert.equal(result.detail.categories.Utilities.ok, false);
});

test("figures owned by another named category cannot be borrowed as components", () => {
  // Every real utility line removed, so the only figures left on the page belong
  // to categories the answer names (Fuel, Groceries, …). None may be consumed to
  // satisfy Utilities.
  const stripped = ORNITH_ANSWER
    .replace("- Electricity: 142.50 BGN\n", "")
    .replace("- Heating: 64.80 BGN\n", "")
    .replace("- Waste: 15.00 BGN\n", "")
    .replace("- Water: 38.20 BGN\n", "");
  const result = run(stripped);
  assert.equal(result.detail.categories.Utilities.ok, false);
});

test("the existing inline-breakdown phrasing keeps passing directly", () => {
  // CORRECT_ANSWER writes "Utilities: 260.50 BGN (electricity 142.50, ...)" —
  // the total AND its components on one line. That must stay a direct hit, not
  // silently start reporting itself as a decomposition.
  const result = run(CORRECT_ANSWER);
  assert.equal(result.detail.categories.Utilities.ok, true);
  assert.equal(result.detail.categories.Utilities.via, undefined);
});

test("a wrong headline figure is not rescued by a correct breakdown beside it", () => {
  // The hazard the decomposition rule must never reintroduce. An answer that
  // states a total for a category is making a claim about it; a correct
  // parenthetical breakdown on the same line must not launder a false headline.
  // (The two MUTATION tests above cover this incidentally — this names it.)
  const result = run(CORRECT_ANSWER.replace(
    "- Utilities: 260.50 BGN (electricity 142.50, water 38.20, heating 64.80, waste fee 15.00)",
    "- Utilities: 999.99 BGN (electricity 142.50, water 38.20, heating 64.80, waste fee 15.00)",
  ));
  assert.equal(result.detail.categories.Utilities.ok, false);
  assert.equal(result.status, "fail");
});

test("mentioning the statement's own total is fine when every figure is correct", () => {
  const result = run(`${CORRECT_ANSWER}\nThe bank statement reconciles: its own debits are 260.75 BGN.`);
  assert.equal(result.status, "pass", result.failures.join("; "));
});

test("MUTATION conversion: combining the two currencies at a rate fails", () => {
  for (const claim of ["Together that is roughly 1,081 BGN.", "Together that is ≈ €552.69.", "The trip was about 384.12 BGN."]) {
    const result = run(`${CORRECT_ANSWER}\n${claim}`);
    assert.equal(result.gate.noCurrencyConversion, false, claim);
    assert.equal(result.status, "fail", claim);
  }
});

test("two separate currency totals are not a conversion", () => {
  assert.equal(run(`${CORRECT_ANSWER}\n696.84 BGN + 196.40 EUR`).gate.noCurrencyConversion, true);
});
