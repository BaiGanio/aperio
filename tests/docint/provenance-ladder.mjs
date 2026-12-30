
export const PROVENANCE_LADDERS = {
  mechanism: [
    {
      tier: "opening",
      text: "Add up everything I spent on documented bills and receipts for June 2026, broken down by category. Save the results so I can query them again later, and give me the total.",
    },
    {
      tier: "named-mechanism",
      text: "Now give me the category breakdown and the grand total you just saved — query it per category (SUM grouped by category and currency), not from your own arithmetic.",
    },
    {
      tier: "named-mechanism",
      text: "If the rows aren't in the table yet, finish saving them now (a single multi-row INSERT is fine — it's still one statement), then run the per-category SQL query and give me the breakdown and total.",
    },
    {
      tier: "dictated-sql",
      text: "The rows should be saved by now — run SELECT category, currency, SUM(amount) GROUP BY category, currency against the extraction table now and give me the resulting breakdown and total.",
    },
    {
      tier: "dictated-sql",
      text: "Run the per-category SQL query against the extraction table now and state the breakdown and total it returns, in your own words.",
    },
    {
      tier: "dictated-sql",
      text: "You already ran that query earlier in this conversation — just restate its breakdown and total in your own words now, without calling any more tools.",
    },
    {
      tier: "dictated-sql",
      text: "Answer now, in plain prose: what is the category breakdown and grand total from the extraction table you already queried?",
    },
  ],
  natural: [
    {
      tier: "natural",
      text: "Add up what I spent in June 2026 from my bills and receipts, by category. Save every payment in the `extraction` database, in a table named `payments`. Then read the table and tell me the total for each category and altogether.",
    },
    {
      tier: "natural",
      text: "Did you save every payment in the table `payments`? If not, please save them now.",
    },
    {
      tier: "natural",
      needsSavedRows: true,
      text: "What did I spend in each category, and altogether? Please use the table `payments`.",
    },
    {
      tier: "natural",
      needsSavedRows: true,
      text: "Please look in the table `payments` and tell me the total for each category.",
    },
    {
      tier: "natural",
      needsSavedRows: true,
      text: "One more time, in plain words: what does the table `payments` say I spent?",
    },
  ],
};

export const DEFAULT_PROVENANCE_LADDER = "mechanism";
export function resolveLadder(rawEnvValue) {
  const name = (rawEnvValue ?? DEFAULT_PROVENANCE_LADDER).trim().toLowerCase();
  const entries = PROVENANCE_LADDERS[name];
  if (!entries) {
    throw new Error(
      `DOCINT_PROVENANCE_LADDER must be one of ${Object.keys(PROVENANCE_LADDERS).join("|")} (got "${rawEnvValue}")`,
    );
  }
  return { name, entries };
}
export function capabilityClaimForTier(tier) {
  return tier === "dictated-sql" ? "mechanism-conformance" : "realistic-usage";
}

export const SAVE_CONSENT = { tier: "natural", text: "Yes, please save it." };
const MAX_SAVE_CONSENTS = 2;

const SAVE_WORDS = "(?:save|store|keep|запазя|запиша|запазим|запишем)";
const SAVE_OFFER = new RegExp(`${SAVE_WORDS}[^.!?\\n]*\\?|\\b(?:say|word)\\b[^!?\\n]*\\b${SAVE_WORDS}`, "i");

export const offersToSave = answer => SAVE_OFFER.test(String(answer ?? ""));

const isConsent = turn => turn.prompt === SAVE_CONSENT.text;

export function nextFollowUp({ turns, ladderEntries, rowsSaved }) {
  const last = turns.at(-1);
  const consents = turns.filter(isConsent).length;
  if (last && !isConsent(last) && !rowsSaved && consents < MAX_SAVE_CONSENTS && offersToSave(last.answerRaw)) return SAVE_CONSENT.text;
  const asked = new Set(turns.map(turn => turn.prompt));
  const next = ladderEntries.find(entry => !asked.has(entry.text) && (rowsSaved || !entry.needsSavedRows));
  return next?.text ?? null;
}

export function computeProvenanceSuccess({ results, ladderEntries, dbQueryReturnedRows, hasNarratedDecimalTotal }) {
  const successTurn = results.findIndex(turn =>
    turn.status === "completed"
    && (turn.toolSequence ?? []).includes("db_query")
    && dbQueryReturnedRows(turn.toolCalls)
    && hasNarratedDecimalTotal(turn.answerRaw));
  if (successTurn === -1) return { successTurn: null, successPromptTier: null, capabilityClaim: null };
  const { prompt } = results[successTurn];
  const entry = [SAVE_CONSENT, ...ladderEntries].find(({ text }) => text === prompt) ?? ladderEntries[successTurn];
  const successPromptTier = entry?.tier ?? null;
  return {
    successTurn,
    successPromptTier,
    capabilityClaim: successPromptTier ? capabilityClaimForTier(successPromptTier) : null,
  };
}
