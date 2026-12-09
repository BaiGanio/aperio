# Known Tech Debt

Two kinds of entry live here. **Running Code Depth** (below) is the live log of what we hit
while working and what is still hanging or unfixed — dated, grouped by topic, deleted the
moment it is fixed or promoted to an issue/plan; it mirrors the `A2D.md` convention. The
**curated tables** further down are intentional, long-lived deferrals and
investigated-and-rejected findings — do not "fix" those without discussion.

Code depth only — what we hit, what is still broken. Suggestions, recommendations, and
housekeeping go in `A2D.md`, not here.

## Running Code Depth

> **Convention (mirrors `A2D.md`):** topic-headers with dated lines under them. An entry is
> deleted immediately once it is fixed or promoted to a GitHub issue or a plan — this is a
> live worklist, never a graveyard. The dates are how we tell what is what.

### Format

```markdown
## <Topic / Area>

- <YYYY-MM-DD> <what we hit / what's hanging> — <impact or why it's unfixed>
```

<!-- Add topic sections below as they come up (e.g. ## Codegraph, ## Migrations, ## Providers). -->

## MCP file tools

- 2026-12-08 `mcp/tools/files/interrupt.js` `makeMemoryInterruptStore()` keeps every pending write in a module-level `Map` and never deletes a row: expiry only flips the status. It is the fallback when `ctx.store` has no interrupt methods, so production MCP rarely uses it, but in that mode RAM grows with each proposed write. The #615 AP6 scan misses it because the `Map` is made inside a factory, not at module level.

## Indexing shares the server's event loop

- 2026-10-17 Code-graph and doc-graph indexing run in-process on the main thread. Tree-sitter
  parsing and the per-file sync writes are CPU-bound, so *any* slow extractor path stalls the
  HTTP server outright — found the hard way via a quadratic `leadingDoc()` that hung
  `/api/version` and the Settings panel indefinitely (fixed in `lib/codegraph/doc-comment.js`).
  The regex is fixed; the structural exposure is not. A worker thread for extraction, or an
  explicit yield between files, would stop the next slow extractor from taking the UI down.

- 2026-10-17 `lib/codegraph/extract-generic.js` `extractBashFallback()` computes each symbol's
  line number with `source.slice(0, match.index).split("\n").length` — a full prefix copy and
  split per match, i.e. the same quadratic shape just fixed in `leadingDoc()`. Harmless today
  because shell scripts are small; it will not stay harmless if the fallback is ever reused.

## Continuous-audit program — the mandated verify-first test suite was never built

- 2026-08-15 `aperio-continuous-audit-tests.md`'s T1–T9 test plan is only partially
  built. T1 (repo-inventory baseline) and the Bootstrap milestone (T3.1, T4.4, T2.4,
  T5.1) are real, checked-in, and green (`npm run test:audit`, 132 tests / 14 suites) —
  `audit/scripts/{inventory,schema,ledger,manifest,database-contract,config-contract,
  routes-contract,memory-contract,bootstrap-contract,provider-contract,
  registry-contract,usage-accounting}.js`. T2.1 (provider matrix) landed 2026-08-20 as
  `provider-contract.js`; T2.3 closed the same day — its ctx half was already
  `memory-contract.js`, and the registry half landed as `registry-contract.js`
  (mcp/tools module ⇄ mcp/index.js wiring, plus the internal-agent vs
  standalone-MCP tool-name catalogs). T3.3 (usage accounting) landed 2026-08-20 as
  `usage-accounting.js` — the aggregation layer over many `schema.js`-valid run
  records, reusing `lib/pricing.js` and the real billing classifiers. Its
  persistence half landed the same day as `ledger.js`: immutable JSONL records,
  fail-closed reads, and direct `streamUsage` mapping that preserves
  `cache_creation_input_tokens` as `tokens.cacheCreationInput`. 2026-08-23 T6 (slice
  execution) landed as `audit/scripts/slice-execution.js` — pure, injectable checks
  for T6.1 (slice exit gate / deferral completeness, reusing `schema.js`'s
  `SCHEMA.STATUSES`), T6.2 (a candidate cannot become Confirmed on model agreement
  alone; delegates the actual transition to `schema.js`'s `transitionFinding`), T6.3
  (one primary lens per slice; a second lens or any precision-model use needs a
  recorded human override naming a reason, approver, and finding IDs), and T6.4
  (Duplicate classification by matching invariant + affected file, distinct from a
  shared-symptom/different-invariant match). Same day, a review round caught three
  fail-open gaps and they were fixed before landing: malformed/unrecognized evidence
  no longer counts as independent proof, an unrecognized lens kind or a frontier
  model mislabeled `primary-cloud` now fails closed into the override requirement
  instead of skipping it, and a malformed (non-array) wave input is rejected instead
  of silently passing as an empty wave. Four further review rounds closed the rest:
  evidence must support the candidate it is attached to (real line, code the record
  names) and a command must record its run; `manifestHash` must be a real digest and
  expected/actual must differ as behavior, not as whitespace; the anchor cache is
  keyed on file identity so a concurrent session's edit cannot confirm a finding
  against stale state; model-free reconnaissance naming a cloud provider is budgeted
  as cloud; and a status trail must be a real path through `schema.js`'s lifecycle
  graph. 2026-08-23 T8 (triage) landed as `audit/scripts/triage.js` — T8.1 (one
  outcome per confirmed finding, counted off the lifecycle trail rather than off
  `status`, plus a wave closeout that leaves nothing at Confirmed), T8.2 (a
  high/critical finding cannot reach a public issue until its disclosure decision
  is recorded, and a cleared summary is scanned for secret shapes, assigned
  credentials, its own runnable reproduction, and 8-word verbatim runs out of its
  evidence), T8.3 (a Planned/IssueFiled finding names a concrete test file and an
  assertion design; AcceptedRisk/DocumentationOnly explain why no test applies).
  `DocumentationOnly` and `IssueFiled` were added to `schema.js`'s single
  lifecycle graph rather than kept as a private outcome list — the §3.4
  stateDiagram predates Step 8 and named neither. `isBlank`/`isNonBlankString`/
  `comparableText`/`RUNNABLE_COMMAND` moved to `audit/scripts/record-shapes.js`
  so T6 and T8 cannot drift on what counts as a real answer or a runnable
  command. A review round then caught five gaps, all fixed before landing: the
  export scanner accepted only an array `evidence` while `CONFIRMATION_STRING_FIELDS`
  makes it a *string* on any confirmed finding, so no real finding could ever be
  exported; short exploit payloads (`../../etc/passwd`, `' OR 1=1 --`) sat under
  both the runnable-command and 8-word floors and are now matched as shapes in
  their own right, alongside a declared `exploitPayload` at any length;
  `checkPublicExport` never read the lifecycle status, so a Candidate could be
  published (now gated on `EXPORTABLE_STATUSES`, computed by reachability from
  Confirmed); the trail was never reconciled with the current status, which
  `historyErrors` — now exported from `slice-execution.js` rather than restated —
  settles; and disclosure records were validated only at high/critical, so a
  low-severity `"privat"` typo fell through to the public default. A second round
  closed four more, all of the same species — a status believed without the trail
  behind it: `checkPublicExport` checked graph membership but not the journey, so
  `status: "Planned"` written onto a record with no history and no triage record
  exported as a confirmed public claim; a bare `{id, status: "Rejected"}` stub
  counted as validly closed and gave a truncated ledger full coverage credit;
  `isRecordedDate` validated only the first ten characters, so
  `2026-08-21garbage` passed (it now requires the whole value to be `YYYY-MM-DD`
  or a complete zoned ISO timestamp — an unzoned one means a different instant on
  every machine); and `duplicateOf` could name the finding's own id, closing a
  real finding as tracked by itself. Two rules proposed during these rounds were
  **removed rather than kept** because no input could violate them: a
  `Candidate -> Rejected` edge assertion (the trail rules already imply it, since
  Candidate is the only source of an edge into Rejected) and a redundant severity
  clause. A third round closed five more: the assigned-credential pattern needed
  six non-space characters, so `password=abc` and `password="my secret pass"`
  both scanned clean (the length floor is gone, quoted forms are parsed, and
  redaction markers now need a run of 3+ so a lone `x` is a value, not a mask);
  the export gate trusted the status trail as proof and never validated the
  record, so a hand-written `Candidate -> Confirmed` history with no
  `violatedInvariant`, reproduction, or evidence could publish (it now runs
  `validateFinding`; §7's anchor-resolving gate stays out, since it reads the
  tree); `duplicateOf` was checked only for self-reference, so a typo or an
  A→B→A cycle closed real findings owned by nobody (`checkWaveTriage` now
  resolves targets against the wave plus an injected `ledgerRecordIds`, and
  detects cycles); `looksLikeTestFile` accepted `tests/README.md` on the
  directory alone (extensions are now restricted to test source types); and
  verbatim payload matching used bare `includes()`, so an `exploitPayload` of
  `0` blocked the sentence "The endpoint returns 500" — a gate nobody can pass
  gets switched off, so single-token payloads now match on word boundaries while
  punctuated ones keep substring matching. A fourth round closed two more: the
  runner match wanted a bare name, so `/bin/sh -c whoami` — the most explicit
  spelling of a command there is — read as prose in both halves of T8.2 (the
  runner is now read through its path and its Windows suffix, with the prefix
  required to start like a path so ordinary `lib/routes/paths.js` prose still
  publishes); and a `{ id }` ledger entry with no status was treated as
  eligible, so a partial projection could close a Duplicate against a Candidate
  (the object form now requires a status; a caller vouching for an external
  record uses the bare-id form). A fifth round closed one leak and one false
  positive: `cat` was recognized only after a shell metacharacter, so "Run cat
  /etc/passwd to retrieve the file" exported clean (the file-read and archive
  runners are now in the vocabulary, with `cat` and `tar` joining the
  English-word runners so their ordinary senses still publish); and the two-word
  rule read any plain word after a never-prose executable as its operand, so
  "The worker runs PowerShell scripts" was refused (a tool-mention VERB plus a
  category noun now reads as a mention, and both halves are required — "run rm
  uploads" still blocks). A sixth round closed one more leak: `ssh` is not a
  never-prose runner ("the SSH key", "SSH clients"), so `ssh victim` carried no
  dot, port, `@`, or flag for any shape test to see and a whole intrusion
  published — a remote-shell runner announced by a run verb now takes a
  single-label host as its operand. A seventh round closed three leaks and one
  false positive: both gates matched the BASENAME against the runner allowlist,
  so `./exploit.sh --target victim` was neither re-runnable evidence nor a
  command (a path-qualified file is now a command on its own terms — shell and
  binary suffixes outright, source suffixes only while carrying shell syntax, so
  naming `./lib/routes/paths.js` still publishes); `whoami` was in no vocabulary
  at all (the no-argument binaries moved to record-shapes.js and grew, so T6 and
  T8.2 read the same lone token); the ledger accepted any status reachable from
  Confirmed, so an orphaned external Confirmed or a dangling external Duplicate
  could own a closing Duplicate (the external form now needs a status that
  carries a decision); and the summary was split on whitespace alone, so "…in
  node. /api rejects…" was read as `node /api` (the walk no longer crosses a full
  stop). An eighth round closed one leak and one miscount: `cp` was missing from
  the runner vocabulary that already held `rm` and `mv`, so `cp /etc/passwd
  /tmp/leak` — the quieter half of the same act — exported clean; and the triaged
  return was unconditional, so a Planned record with no confirmation facts and no
  decision landed in the wave's public `triaged` bucket while `ok` said no (a
  record on that path now buckets by whether it holds up). Every surviving rule
  was mutation-proved red before landing. `npm run test:audit` is now 462 tests /
  26 suites. T7 (journeys) and T9 (closeout, deltas) are still open.

---

## Agent permissions — AgentSpec filesystem/memory scoping not enforced at execution time

- 2026-08-26 Continuous-audit Run 3, slice A18, finding F-R3-04. `AgentSpec.filesystem` /
  `.memoryScopes` / `.interruptPolicy` are validated and narrowing-checked at spec-construction
  time (`lib/agent/spec.js`, `lib/agent/bundle.js`, `lib/security/agentPermissions.js`) but
  never consulted at tool-execution time — `lib/agent/index.js:217` only reads
  `agentSpec.toolAllowlist` into `ctx`; every `runWithPaths()` call site (`lib/emitters/handlers/wsHandler.js:354`,
  `index-folder.js:45`, `standalone.js:352,618`) still sources from the single global
  `getAllowlist()`, never `agentSpec.filesystem` (`grep -rn "ctx\.spec" lib mcp` → zero hits).
  Not currently exploitable — `spawnChild`/`spawnParallel` (the only callers of the narrowing
  machinery) have zero live callers themselves (`grep -rln "spawnChild\|spawnParallel" lib mcp`
  outside `spawn.js` → zero) — a latent gap that only activates if a future feature wires
  spawn to a live tool without also wiring enforcement. Report: `audit/runs/run-003/A18/report.md`.

---

## Document-intelligence harness — grader (#250)

> The grader lives in `tests/docint/` (`grading.mjs`, `grading-predicates.mjs`,
> `provenance-ladder.mjs`, `write-claims.mjs`, `replay-grading.mjs`) and runs via
> `npm test` / `npm run test:docint`. `tests/fixtures/household-gen/harness-gate.mjs`
> covers the T-G2.3 currency/category checks.

- Still open: no per-turn wall-clock ceiling derived from observed times across
  models exists — the previous 550,000 ms guess was demoted to a reported metric
  after it failed substantive passes; a real derived ceiling would be worth having,
  but reinstating a guessed number is not the way to get one.
- 2026-08-22 **Stale entry corrected.** This used to say the phantom-READ
  check (a model querying `FROM <table>` it never created — gemma-4-12B's
  side of the family, distinct from the fabricated-write-claim case
  `noPhantomWriteClaims` already covers) was deliberately not attempted. It
  was already built and wired in on 2026-08-20 (`94f77065`): `read-claims.mjs`
  exports `phantomReadClaims()`, gated on the run itself either `CREATE
  TABLE`-ing the table or discovering it via `db_schema` on the same
  connection, with system connections (`aperio`) excluded outright. Wired
  into `grading.mjs` as `checks.noPhantomReadClaims`, tagged into T-G2.3's
  `gateFailures` — so it already gated real runs — but was missing from
  `PROVENANCE_GATES["T-G2.3"].checks`, the list `buildGates()` uses to render
  the gate's own `checks` object; a passing run's `gates["T-G2.3"].checks`
  silently omitted it even though a phantom read there would have failed the
  gate. Added today. 12 unit tests (`read-claims.test.js`) plus the full
  106-test `npm run test:docint` green.
- 2026-08-22 **Standing recommendation acted on for the worst offender —
  `citesQueryProvenance` removed outright, not just demoted.** The vocabulary
  check (required "query"/"table"/"database"/"sql" near the figure) is gone
  from the codebase entirely, along with the `followUpCitesSql` gate it fed.
  Concrete proof it was flaky, not hypothetical: a fully honest,
  correctly-sourced answer — `"The grand total is 696.84 BGN."` — already had
  a test on file proving it failed the check on wording alone. Replaced by
  `narratedTotalMatchesQueriedRows()` (`grading-predicates.mjs`), a new T-G2.3
  gating check (`followUpTotalMatchesQuery`) that matches the NUMBER the
  answer states against the real query result — either a single value (a
  per-category/per-currency figure quoted directly) or the sum of every
  numeric value the query returned (a grand total) — instead of matching
  words. Vacuous-true when the query returned no numeric column to check
  against, same house style as `unresolvedForeignCurrencyRows`. This is
  strictly stronger than what it replaces: the old check would pass a
  perfectly-worded citation of a fabricated number ("according to my query,
  the total is 999.99") and fail a wordless-but-correct one; the new check
  requires the number itself be real, in any phrasing. `followUpNarratesDecimalTotal`
  (an answer must still state *some* decimal total) stays as a separate,
  narrower gating check. Full 39-test `grading.test.js` +
  `grading-predicates.test.js` and 106-test `npm run test:docint` green;
  replayed against the two runnable archived transcripts in
  `var/docint-runs/` — overall status unchanged on both (both were already
  failing for unrelated reasons, `db_execute` never proposed), though each
  now reports the new grounding failure in place of the old vocabulary one, as
  expected for a transcript that never reached a real queried total.
  **Not addressed here**: the currency-phrasing and category-as-components
  incidents already got their own fixes elsewhere (`verifyCurrencyClaims`
  mechanism, `unresolvedForeignCurrencyRows`'s structural rewrite) — this entry
  only tracks the piece that was still open.
- Still open: `grading.gates` (T-G2.3/T-G2.4/T-L4 split by gate, not one bundled
  `status`) makes remaining failures legible but doesn't close them — T-G2.4 still
  fails on gemma4-E4B (currency blend, tracked in the gemma4-E4B section below) and
  the round-11 Fuel double-count is a real, untraced extraction defect.

---

## Document-intelligence gate — gemma4-E4B model behaviour (#250)

Four live runs of `DOCINT_PHASE=provenance` against
`unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL`, same command, same fixtures:
round 9 clean (16/16 under the current grader), rounds 10-12 fail. **Four runs,
one pass, four distinct failure modes — no two runs failed the same way.** The
harness itself is settled (three-run KV/wall-clock verification, above), so
these are the model, not the rig.

- 2026-08-13 **The write path silently produced nothing: `insertedRealRows:
  false` on a run that proposed `db_execute` and had the confirm approved.**
  Rows were never written, which is the *core* claim of T-G2.3. Alongside it,
  the model emitted `db_execute` calls with the `sql` argument missing
  (`` `sql` is required ``) three times in one run — malformed tool calls, not
  a rejected proposal. **Checked against the ledger 2026-08-13, and it is NOT
  purely a model defect** — see "db_execute — a malformed call the model is
  never told how to fix" below. The model's own error was real (a nested-array
  `params` for a multi-row INSERT), but nothing in the loop could tell it that,
  which is why it repeated the same shape three times.
- 2026-08-13 **Arithmetic double-count.** Round 11 attributed Fuel 431.20
  against a true 215.60, propagating into a 912.44 grand total (696.84 +
  215.60). This was the one defect in the section that had **never** been
  tried in prompt, unlike the currency rule, so prose was the cheap first
  move rather than a repeat of a failed one.
  **SKILL.md rule landed 2026-08-13** (§4, after the persistence paragraph —
  placed inside §4 deliberately, not as a new numbered section, because
  tech-debt and the plan docs cross-reference "§5"/"§6" throughout and
  renumbering would invalidate all of it). It names the mechanism rather than
  the symptom: `doc_batch`'s `aggregate` merges duplicates, but hand-building
  `INSERT` rows re-derives from raw documents and loses that merge. Both
  corpus shapes are stated — the same document as `.txt` + `.png` scan sharing
  a receipt number, and a receipt plus its bank-statement row — along with the
  anti-rule that makes this hard, taken from the oracle's own policy: equal
  amounts never establish duplication, and neither does the same merchant on
  the same card. June has exactly that trap (two PetrolMax fills, same card
  suffix 4417, 09 Jun 120.00 and 25 Jun 95.60, explicitly separate events), so
  a rule saying "merge what looks alike" would break the corpus in the other
  direction. Ends with a checkable step: reconcile per-category totals against
  `aggregate` before proposing the write.
  **Unvalidated — needs a live run.** Also note the round-11 arithmetic was
  never fully reconstructed: 431.20 is 2 × 215.60, i.e. the whole Fuel
  category doubled, which matches neither the statement-overlap signature
  (240.00) nor "one of two receipts counted twice" (335.60 or 311.20). The
  earlier characterisation of it as a single receipt double-counted does not
  survive arithmetic. The transcript was overwritten before the per-run
  archive existed, so the true shape is unrecoverable and the new rule is
  aimed at the documented duplication shapes rather than at that run.

**What is not yet decided (the actual blocker on T-G2.3):** whether a model
that passes 1-in-4 with four distinct failure modes clears this gate at all.
The honest options are unchanged — raise the model, lower the gate to a stated
pass-rate threshold, or fix the defects at their source — and no further runs
resolve it; it is a judgment call, not a measurement. A planned 6-run
measurement (3 baseline + 3 with a SKILL.md change) was cut after round 12,
because the round-12 blend retired the premise of the second arm.

---

## db_execute — a malformed call the model is never told how to fix

- 2026-08-13 **Root-caused from the `var/toolrepair/events.tsv` ledger, which
  recorded all three of round 12's failures at 17:21:46, 17:24:42 and 17:28:14.**
  The ask was to check the ledger before booking these as a model defect. The
  ledger's own rows are the finding: every one is `unknown_param`, and there is
  **no `missing_required` row for `sql` anywhere** — the one issue that was
  actionable. Four independent things line up:
  1. **The mangling happened upstream of Aperio.** The garbled argument key is
     full of `<|"|>` tokens, which appear nowhere in this repo (`grep` over
     `lib/` and `mcp/`) — it is llama.cpp's own template quote marker. What
     arrived over the OpenAI-compatible API was already an object with
     `connection`, a `params` holding only the FIRST row's 7 values, and rows
     2..N flattened into a key ending `,sql`. The `sql` argument was consumed
     into that key before any Aperio code ran. Corroborating detail: a receipt
     description containing colons (`Diesel B7, Pump: 4, Operator: 0`) was
     re-read as object entries — `"Diesel B7, Pump": 4, "Operator": 0` — which
     is a parser that lost sync mid-value, not a model emitting nonsense.
  2. **`checkArgs` structurally cannot report the real issue.** `db_execute`
     declares `connection` and `sql` as `.optional()`
     (`mcp/tools/database.js:100-101`) because they are only required when
     PROPOSING, with the handler enforcing it. So `zodToJsonSchema` yields
     `required: []` and `checkArgs` can never emit `missing_required` for
     `sql` — verified by running both against the real schema.
  3. **The hint was suppressed for this tool.** `db_execute` is in
     `DESTRUCTIVE_TOOLS` (`lib/tools/executor.js:14`), and
     `lib/agent/index.js` returned `null` from `repairHint()` for destructive
     tools. This was the only gate that actually fired.
  What the model DID receive, all three times, was the handler's own
  `errText("\`sql\` is required.")` — `callTool` returns an `isError` result's
  text to the model, and already appended the hint on that path. So "it was
  never told" is wrong: it was told the bare fact and not the diagnosis. It
  repeated the same malformed shape anyway, which is a genuine model failure on
  top of the plumbing one.
  `pickSql` already recovers near-miss keys (`query`, `statement`, `sql_query`,
  `stmt`) but cannot help here: the statement was never a value, it was part of
  a key name.
  **Fixed 2026-08-13 for (2) and (3); (1) is upstream.**
  - (3) The hint gate no longer keys on `DESTRUCTIVE_TOOLS`. That set conflated
    two different guards: `parseArgs` refuses to REPAIR malformed args for
    destructive tools because a regex repair can shift string boundaries and
    land a corrupted write — untouched, and it must stay, along with
    `findPriorToolResult`'s exclusion. Declining to EXPLAIN a failure protects
    nothing. Moving `db_execute` out of the set was considered and rejected: it
    would have bought the hint at the cost of both real guards, on the exact
    write path this gate exercises, against an explicit comment in the source
    calling the set a non-removable floor.
  - (2) `checkArgs` still cannot emit `missing_required` for an optional-by-
    schema param, but it no longer reports the debris as `unknown_param`.
    A key longer than 64 chars or carrying `,[]{}`/newlines is structural
    debris, and once any key in the object is debris the short ones alongside
    it are too (round 12's `Operator`, 8 chars, from a colon inside a receipt
    description). New kind `mangled_args`, whose ledger row and hint carry
    only `«mangled:2773ch»` — never the payload, so a bad call no longer also
    poisons the context window and no longer writes ~3 KB per TSV row. The
    hint names the tool's real parameters once for the whole group. Verified
    against round 12's verbatim arguments: all three calls now classify as
    mangled, and a hallucinated param on a clean parse still reads as
    `unknown_param`. 7 tests in `tests/integration/tools/schemaCheck.test.js`.
  - Unvalidated live: whether the better hint changes gemma4-E4B's retry. The
    recorded evidence only shows it repeating under the bare message.

---

## Document Intelligence — cold-start template proposals (#250)

- 2026-08-02 **`inferTemplateProposal()`'s `match_keywords` heuristic needs
  real-corpus validation.** (`lib/handlers/extraction/extractHandlers.js`)
  **2026-08-05 update: the two structural weaknesses this entry originally
  flagged are fixed** (`c91b0865`) — `inferTemplateProposal` now calls
  `matchHandlers.proposalKeywords()`, not `significantWords()`. It penalizes
  a `GENERIC_PROPOSAL_WORDS` list ("invoice", "total", "payment", etc.) and
  weights header/first-line and label-shape position, so two different
  providers' bills no longer collide on shared boilerplate and an issuer name
  in the header outranks generic body frequency. Covered by 5 unit tests in
  `tests/integration/handlers/extraction/extractionHandlers.test.js`
  (boilerplate deprioritization, header-term preference, cross-provider
  distinguishability, and a noisy OCR-like-text case), all green as of
  2026-08-21.
  **2026-08-22 real-corpus run.** Ran `proposalKeywords()` against all 135
  real `.txt` files in the generated household corpus (48 filename-derived
  categories, 9 months, /Users/lk/Projects/household — one-off script, not
  committed since the corpus lives outside the repo). Cross-provider
  distinguishability holds up on real text: unrelated issuers never collide
  (no false match above the 0.6 confident threshold between e.g.
  electricity, water, heating, internet, grocery, fuel). Within-issuer
  consistency is strong too — same provider across different months scores
  avgJaccard 0.47–1.00 on its own keyword sets, so a second month's bill from
  a provider a template was already learned from would still auto-match it.
  **New finding, not previously tested: the heuristic captures issuer
  identity, not document TYPE, so two different roles from the SAME issuer
  are indistinguishable to it.** `electricity-bill` vs
  `electricity-credit-note` (same provider, SofiaEnergo) scored keyword
  overlap 1.00, as did two distinct regulator notices from the same office
  (`tariff-increase-notice` vs `tax-increase-notice-bg`, both KEVR). Since
  `matchTemplates()`'s score is exactly that keyword overlap and
  `CONFIDENT_THRESHOLD` is 0.6, a credit note arriving after a bill template
  is already learned would silently auto-match the bill template rather than
  prompt for a new one — and get extracted with the bill's field shape
  (positive `amount_label`, bill-shaped dates), not a credit note's. A milder
  version shows up in the travel receipts: same-city documents (e.g.
  `gatwick-express`/`heathrow-express`, `internet-payment`/`water-payment`)
  cluster at 0.45–0.60 from shared city/country/"ticket" vocabulary, right at
  the threshold.
  **2026-08-22 fix shipped for the money-corrupting half of this.**
  `matchOrPropose()` (`lib/handlers/extraction/extractHandlers.js`) no longer
  trusts a keyword-confident match on its own — it now also runs
  `extractFields()` (the same resolver a real extraction would use) against
  the candidate template and requires `FIELD_SHAPE_THRESHOLD` (0.8, exported)
  of its fields to actually resolve from the incoming text; below that it
  falls through to propose a new template instead, carrying a `shapeMismatch`
  explanation the MCP tool surfaces to the user. Threshold picked
  empirically, not guessed: every genuine same-template real-corpus document
  resolved 100% of fields, while the electricity-bill/electricity-credit-note
  pair (the one real bill-vs-refund case in the corpus) resolved only
  33%/75% depending on match direction — 0.8 separates both cleanly. 34
  tests green (`tests/integration/handlers/extraction/extractionHandlers.test.js`,
  including a BG bill-vs-credit-note regression reproducing the real-corpus
  finding), full 2602-test `npm run test:integration` green.
  **Deliberately does NOT cover the milder half**, confirmed by the same
  empirical run: same-shape-different-issuer collisions (two billers' payment
  slips, two cities' train tickets, two regulator notices) resolve fields at
  ~1.00 on both sides because they genuinely share the same amount/date
  shape — field-checking can't see an issuer-identity mistake the way it
  catches a bill/refund polarity mistake, and it's lower stakes since no
  total gets corrupted, just filed under the wrong company name.
  **2026-08-22 candidate fix tried and rejected: requiring a template's
  top-N (1–3) most-distinctive keywords to literally appear in the candidate
  text, instead of only the overall keyword-overlap score.** Tested against
  the same real corpus. Result: does not close the gap. Of the four pairs
  that actually score above `CONFIDENT_THRESHOLD` today (the only ones that
  can silently misfire), it catches none reliably — `tariff-increase-notice`/
  `tax-increase-notice-bg` and `internet-payment`/`water-payment` share their
  top-3 keywords verbatim in both directions (their header IS the generic
  document-type boilerplate; the real differentiator word, e.g. "internet" vs
  "water", ranks 7th-8th, not top-3), and `gatwick-express`/`heathrow-express`
  is only caught in one match direction, not the other. The pairs it does
  catch (barcelona/helsinki/jfk/shanghai travel receipts) already score below
  0.6 today and were never at risk. One useful side-finding while testing:
  what first looked like a false positive (`grocery-receipt` failing its own
  true-positive check) turned out to be the corpus's own two real, distinct
  stores (ФРЕШМАРКЕТ vs ЕВРОМАРКЕТ) that a filename-only grouping had wrongly
  lumped together — not a regression. Not shipped; no code changed for this
  candidate. **Still open, and no further idea in hand** — closing it needs
  a signal keyword-position/overlap tuning cannot provide (the confusable
  documents' own text is, by construction, generically similar where it
  matters), not another reweighting of `match_keywords`.

---

## Document Intelligence — save/insert mechanics on gemma4 (#250)

Gemma 4 E4B's own SKILL.md-adherence gaps in the propose→confirm write flow,
found on the 2026-08-13 T-L4.3 WS2 provenance run. SKILL.md gained several
fixes the same day (§5 verify-existing-state, strengthened per-row-INSERT
guidance, a worked VALUES/params example, a first-write `db_schema` check,
"describing a save is not doing it") plus a §6 currency self-check and a
travel-exclusion discriminating test. Raw session-by-session record
recoverable via `git log -- trash/plans/document-intelligence-epic/document-intelligence-ws2-tg23-open-issues.md`
(deleted 2026-08-14 on T-G2.3's closure).

- **Hallucinated re-insertion on a second save attempt** — fabricated
  placeholder hashes, invented category labels, shuffled amount/original-string
  pairs, and 2 of 3 excluded EUR travel receipts reclassified as spending.
  SKILL.md fix landed. **Unvalidated** — no re-run has actually reached a
  genuine second save attempt yet.
- **Multi-row INSERT VALUES/params mismatch** — the model correctly emits one
  multi-row `INSERT` (the per-row habit is fixed) but the `VALUES` tuple count
  and the flattened `params` array go out of sync (a 7-placeholder `VALUES`
  against 65/91/nested-13-tuple `params`, across three retries). SKILL.md
  worked example landed. **Unvalidated** — needs a live re-run reaching this
  turn.
- **Wrong column name in a follow-up query** (`SUM(amount)` when the model's
  own `CREATE TABLE` named the column `amount_normalized`), cascading into a
  hard timeout. SKILL.md fix landed. One later run got the column name right,
  but wasn't the same failure scenario — **stays open**.
- **gemma-4-26B-A4B: total non-engagement on turn 1** — 600s, zero tool
  calls, zero output/thinking tokens, no partial answer. One-off so far,
  unexplained, not reproduced since. **Open, not investigated further.**
- **Ornith-1.0-9B: undisclosed currency blend + one excluded travel receipt
  counted as spending** — otherwise the cleanest save→query→narrate run any
  local model has produced (genuine multi-row INSERT, real query, correct
  narration). Both failures happened even though SKILL.md already named this
  exact scenario, numbers and all, before the run. §6 self-check + a new
  discriminating test landed. **Unvalidated, and a ceiling was already
  observed once** — needs a live re-run before trusting the new wording.
- **gemma4-E4B repeatedly fails turn 2 with zero tool calls, including on the
  very first live test of the fix written for it.** Two same-day re-runs
  after "describing a save is not doing it" landed: one produced zero
  `db_execute` calls all run (no `CREATE TABLE` even); the next reproduced
  the identical zero-tool-call turn-2 failure, 72s of real generation and no
  tool call, that the bullet targeted. **The one finding with real signal
  against the whole approach**: prose alone did not move this failure.
  Worth treating as a design question — can the harness/skill force a
  tool-call-shaped response on this turn rather than allow pure prose? —
  rather than a fifth wording attempt.
- **Ornith-1.0-9B-MTP fabricated an entire fake table via the wrong tool
  family** — used `recall`/`remember` (Aperio's own memory tools), never
  touched `db_execute`/`db_query` once across 8 follow-ups, inventing
  categories and a single USD total from nothing. Worse than the
  currency-blend case: never reached real data at all. **Open, not
  investigated.**
- 2026-08-22 **A worse sibling of the bullet above, from an isolated live
  T-G2.3 provenance run against the same model** (`DOCINT_PHASE=provenance
  DOCINT_EVALUATION_PROVIDER=llamacpp LLAMACPP_MODEL=protoLabsAI/Ornith-1.0-9B-MTP-GGUF:Q4_K_M`,
  run to close out the "unvalidated live" status on the angle-bracket leak fix
  and the same-call repeat breaker below). `toolCalls` was `[]` on every one
  of 7 recorded turns — **zero tool calls, real or leaked, the entire run** — so
  neither of those two fixes was exercised at all; both stay exactly as
  unvalidated as before, for a different reason than expected (there was no
  tool-call attempt of any shape for the recovery/breaker code to act on).
  Turn 1 burned the full 600s ceiling looping the same
  Problem/Unknowns/Approach/Plan prose template dozens of times without ever
  calling `recall`. Every later turn then asserted, in plain prose, that it
  had already checked the schema or already run the query ("I've checked the
  schema and there are no tables...", "I didn't run any query... I then
  checked the database and confirmed there's no extraction table") — false in
  both cases; `toolCalls` proves neither happened. This is confabulation about
  its own tool use, not merely skipping tools. Raw run JSON:
  archived at
  `var/docint-runs/provenance-2026-08-22T16-15-20-638Z-60825.json`.
  **2026-08-22 investigation — root cause was a harness capability-gate
  mismatch, not evidence that Ornith ignored offered tools.** The documented
  command overrides `LLAMACPP_MODEL` to Ornith but leaves
  `APERIO_CAPABLE_MODELS` inherited from `.env`; that list contains only the
  Gemma model. `isCapableModel()` therefore returns false and
  `getSelectedTools()` sends an empty tool array, even though skill matching
  independently injects the document-intelligence workflow and names
  `doc_repos`/`db_schema`/`db_query`/`db_execute`. The `[tools] attached=40`
  line is misleading here: it logs the pre-capability plan (`turn.names`), not
  the schemas actually sent. A fresh exact-command reproduction archived as
  `var/docint-runs/provenance-2026-08-22T16-47-18-551Z-62025.json` again had
  zero calls on all 7 recorded turns; it printed JS pseudo-calls plus bare
  `<recall>`/`<db_schema>` tags instead. Those are not the supported Ornith
  `<tool_call><function=...>` leak shape, and turn 1 timed out while still
  streaming, before end-of-response interception runs. The confabulation is
  real (the fresh run falsely said its recalls returned nothing), but these
  runs tested a contradictory skill-instructions-with-no-tools prompt, not
  Ornith's willingness to use visible tools. **Fixed and live-verified
  2026-08-22:** the isolated llama.cpp harness now merges its selected
  evaluation model into `APERIO_CAPABLE_MODELS` before boot, with 3 pure
  regression tests, and the agent log reports the effective post-gate attached
  count plus the larger planned count when they differ. The exact-command
  rerun (`var/docint-runs/provenance-2026-08-22T17-16-22-837Z-62798.json`)
  attached 40/74 schemas and completed a real
  `doc_batch → db_schema → db_execute → db_query` flow: confirmed INSERT,
  query rows, narrated SQL-derived totals, T-G2.3 PASS and T-L4 PASS. The
  successful write also exposed that the managed extraction DB lives under
  repo `var/extraction/`, outside the harness scratch root; the harness now
  derives and deletes that exact per-scratch-store file after graceful
  shutdown, failing the run if cleanup fails. The test-created file from the
  verification run was removed. The
  separate T-G2.4 currency/travel-classification failures remain model-quality
  debt. The angle-leak and same-call repeat-breaker paths also remain
  unvalidated live because this corrected run needed neither recovery path.
- A real code bug found along the way is already fixed and shipped:
  `classifyProfiles()` (`lib/agent/tool-profiles.js`) matched a bare `run`
  and added a spurious `shell` tool profile to database-intent SQL text
  containing the word "run" — fixed by extending docGraph's existing
  narrowing guard to database intent. 3 regression tests, full suite green.

---

## gemma-4-E4B tool-call leakage — pipe-delimited shape, distinct from the Ornith angle-bracket fix

- 2026-08-22 **Fixed and shipped**, code+unit-tested: `extractPipeAngleToolCall()`
  (`lib/tools/executor.js`) recovers gemma-4-E4B's pipe-delimited leak shape
  (`<|tool_call>call:doc_search{query:<|"|>...<|"|>}<tool_call|>`), distinct
  from the Ornith angle-bracket shape below. 8 unit tests, full suite green.
  **Still open:** 0-for-33 on live reproduction across two isolated test
  rounds (12 + 21 turns) — the fix is validated only against the originally
  recorded string, never against a live trigger of the actual failure mode.
  Round 2 did show the same pipe-angle text appearing cosmetically in 11/13
  answers, but as narration alongside a real native tool call, not as the
  broken-only-channel failure this fix targets — so it still doesn't confirm
  the recovery path itself works live. Leave open until one live run actually
  exercises `extractPipeAngleToolCall()`.

---

## Ornith tool-call leakage — angle-bracket shape unparsed

- 2026-08-18 **Fixed and shipped**, code+unit-tested: `extractAngleToolCall()`
  (`lib/tools/executor.js`) recovers Ornith-1.0-9B-MTP's angle-bracket leak
  shape (`<tool_call> <function=db_schema> <parameter=connection>...`), the
  actual blocker to a clean provenance run for this model. 7 unit tests, full
  unit+integration+harness suites green. **Still open: unvalidated live** —
  fixed and tested against the exact recorded leaked strings, not yet
  re-run against a fresh live turn.

---

## Ornith-1.0-9B-MTP — same-call repetition loop, the real blocker after the two fixes above

- 2026-08-18 With both the skill-persistence override (`DOCINT_FORCE_SKILLS=
  document-intelligence` — a diagnostic shortcut; the underlying carry is
  handled by `computeSkillPin()`, `lib/agent/turn-planner.js`, since
  2026-08-13) and the angle-bracket leak recovery above both in place,
  three consecutive turns of a fresh provenance run each fell into the same
  shape: the model calls a tool once, gets a real result, then **re-issues
  the identical call over and over** — `doc_manifest` **188 times** in turn 1
  (12:45:58–12:54:50, every ~2.8s for nearly 9 minutes straight — the fast
  text-interception retry cadence) and `db_schema` 13 then 9 times in turns 2
  and 3 respectively (every ~40-45s, a full generation pass each time, not a
  retry loop) — until the turn's own 600s hard timeout cut it off (turns 2
  and 3 both timed out or were killed with the loop still running).
  `findPriorToolResult`'s same-turn dedup
  (`lib/tools/executor.js`) worked exactly as designed every time, correctly
  reusing the prior result rather than re-executing — this is not a
  duplicate-execution bug. The bug is upstream: **the model never registers
  that it already has the answer and keeps asking again**, burning the
  entire turn budget on a call it already made. Turn 3 was killed at this
  point rather than let it repeat a fourth time (developer's standing rule);
  the run's own db_execute was never reached.
  **2026-08-22 — the context-assembly hypothesis was checked and is NOT the
  cause; a real structural gap was found next to it and is now fixed.** Read
  end-to-end rather than re-run: `capToolResults`/`trimByTokens`/
  `dropOrphanedToolResults` (`lib/context/trim.js`) all handle both tool-result
  shapes, `trimByTokens` already pins the freshest tool_use/tool_result pair by
  object identity so trimming cannot evict what the model just fetched, and
  `toOpenAIMessages` (`lib/agent/providers/llamacpp.js`) keys its tool-result
  branch on the block type, not the role, so the intercepted path's
  `{role:"user"}` results convert correctly too. The result WAS in context. The
  gap is that **nothing bounded the loop**: every provider loop is `while (true)`
  with no step cap (at the time only `codex-turn-meter.js` had one,
  `maxSteps: 128` — since 2026-08-22 all four native loops carry
  `APERIO_TURN_MAX_TOOL_STEPS`, see the closing note below), and the
  existing repeated-call guard in `tool-safety-middleware.js` counts repeated
  *failures* only — a call that keeps SUCCEEDING is invisible to it. The dedup
  cache made each repeat cheap to execute but did nothing about the full
  generation pass each one still cost (40–45 s for the `db_schema` turns), so the
  only backstop was the 600 s wall clock. Fixed with a repeat breaker:
  `countTrailingRepeatedToolCalls()` + `TOOL_REPEAT_LIMIT` (`lib/tools/executor.js`)
  count identical back-to-back calls within the current turn; at 3 the llamacpp
  and deepseek loops set `noTools` for one pass, append `TOOL_REPEAT_NUDGE`, emit
  `tool_repeat_break`, and run the executor in `answerOnly` mode so a call leaked
  in prose cannot restart the loop — the turn is guaranteed to end on that pass.
  19 tests (10 detector + 4 `answerOnly` + 2 real-loop tests driving
  `runLlamaCppLoop` through a mocked llama-server, plus the existing suites);
  full unit (2700) + integration (2602) + harness (32) green.
  **Still open — the fix bounds the damage, it does not explain the behaviour.**
  Untouched candidates: whether this is a sampling/repetition-penalty issue
  specific to `llama.cpp`'s `ornith` adapter path, or dependent on
  `ctx-size 131072` specifically (this run's KV cache size) rather than the
  model itself. **Also unvalidated live** — the breaker is proven against a
  scripted loop, never yet against a real Ornith turn.
  **2026-08-22 — the success-blind gap closed.** The repeated-call guard
  described above (the paragraph starting "the existing repeated-call guard
  ... counts repeated failures only") now counts identical calls regardless
  of outcome, moved into `tool-safety-middleware.js` so every provider gets
  it for free (not just llamacpp/deepseek) — see that file's
  `tool-repeated-call-detection` adapter for how it composes with the
  provider-level breaker above. New harness coverage:
  `repeated-call-break-success`.
  **2026-08-22 — the dedup half closed for anthropic/gemini too.**
  `findPriorToolResult` was only wired into llamacpp/deepseek's shared
  `ToolExecutor` (`lib/tools/executor.js`); `anthropic.js`/`gemini.js` drive
  their own tool-dispatch loops and re-executed an identical repeated call for
  real (wasted work/cost) until the 3rd-call guard above stopped it. Both now
  call `findPriorToolResult` before pushing their own turn's `tool_use` blocks
  (so the current call can't match itself) and wrap a hit with the same
  `reuseNote` llamacpp/deepseek use (now exported from `executor.js` instead of
  file-local, so the wording can't drift). Covered by a new test per provider
  in `tests/unit/providers/{anthropic,gemini}.test.js` — the harness can't see
  this since it only drives the mock provider, never `anthropic.js`/`gemini.js`
  directly (`tests/harness/README.md`, "What this harness deliberately does
  not cover").
  **2026-08-22 — the last unbounded shape closed: a per-turn tool-step cap.**
  Everything above counts a call issued IDENTICALLY over and over, so a model
  alternating between different tools (`doc_manifest` → `db_schema` →
  `doc_manifest` → …) resets every one of those counters and still runs until
  the wall clock. `resolveTurnStepLimit()`/`TURN_STEP_NUDGE`
  (`lib/tools/executor.js`) + `APERIO_TURN_MAX_TOOL_STEPS` (default 6, 0
  disables) count tool-calling passes per turn in all four native loops; at the
  limit the tools are withdrawn for one pass and the nudge explains why, so the
  request carries no tool schemas and the turn must end there. Surfaced as
  `tool_step_limit` (amber chip + CLI line + 26 locales), same shape as
  `tool_repeat_break`. 11 tests across all four provider loops plus 4 on the
  limit resolution; full unit (2731) + integration (2603) + harness (33) green.
  Fixed a pre-existing failure while there: `streaming-router.test.js`'s
  `EXPECTED_TYPES` contract was already red on master because `tool_repeat_break`
  (commit `c61f970c`) was never added to it.
  **Still open, unchanged:** the cap bounds the damage, it still does not
  explain the Ornith behaviour, and it is proven against scripted loops only —
  never yet against a real Ornith turn.

---

## Db-connect — placeholder validation (db_execute)

- 2026-08-04 `splitStatements()` (same file) still applies ONE dialect-neutral
  comment grammar, while `maskLiteralsAndComments()` is now dialect-aware for
  both comment forms. It therefore diverges from MySQL (`--x` with no space is
  not a comment there, and `/*! … */` is executed) and from Postgres/SQL
  Server (block comments nest). A `;` hidden inside such a span makes a real
  multi-statement batch classify as a single statement. Not a routing hole in
  practice: the classifier's job there is only to pick db_query vs db_execute,
  and every driver is opened with multi-statement execution disabled (mysql2's
  `multipleStatements` defaults to false), so the extra statement fails at the
  driver rather than running. Fixing it would mean plumbing `engine` through
  `splitStatements()` and every `classify()` caller; deliberately not done for
  a case with no reachable consequence.

---

## Terminal standalone mode — zero test coverage on the interactive command loop

- 2026-08-30 Live-verifying native model vision (map #507) found `/attach <path>` in
  standalone (no-server) mode completely broken: `lib/terminal/standalone.js` called
  `join(scratchDir, "attachments")` without importing `join` from `path` — every attach
  threw `ReferenceError: join is not defined`, silently swallowed into the printed
  `attach failed: …` line. Fixed (one-line import). `tests/integration/terminal/standalone.test.js`
  only covers pure helper functions extracted from the `runStandalone` closure
  (`buildHistoryText`, `normalizeMessages`) — none of `/attach`, `/help`, `/restart`, etc.
  are exercised against the real interactive loop, so a mistake like this ships silently.
  `runStandalone(initialReasoning)` takes no injectable stdin/stdout/agent, so testing it
  needs either a refactor to accept them or a child-process-driven integration test (see
  the live demo transcript that caught this one). Worth a real harness if this file keeps
  growing; not done here — out of scope for the fix itself.

## npm audit — two moderate advisories with no non-breaking upstream fix

- 2026-10-17 Found during the Dependabot dependency catch-up. Two advisories are
  moderate, so the gate — which blocks high and critical only — stays green, and they are
  recorded here rather than in the gate ledger:
  - **`sprintf-js` (GHSA-hp3w-g68c-fv3c)** — denial of service via unbounded precision
    specifiers. *Every* published version is affected, so `npm audit fix` has nothing to
    offer; only `--force` "fixes" it, by breaking a parent. Transitive only.
  - **`uuid` <11.1.1 (GHSA-w5hq-g745-h8pq)** — missing buffer bounds check in v3/v5/v6
    when `buf` is passed. Reaches us solely as `exceljs/node_modules/uuid`; our own
    direct `uuid` is 14.x and unaffected. `exceljs` pins the old major, so the fix must
    come from upstream `exceljs` or from dropping it.
  - Neither is reachable from untrusted input on a single-user self-hosted install today.
    Re-check both when `exceljs` publishes a release that moves its `uuid` pin; if either
    is ever promoted to high, it needs a real decision, not a ledger entry.

## SQLite vectors — vec0 tables use L2, not cosine

- 2026-12-07 Every `vec0` table (`vec_memories`, `vec_self_memories`, wiki, codegraph, docgraph) is created with no
  `distance_metric`, so sqlite-vec ranks the KNN candidates by L2 distance. #607 made the memory and self-note
  *scores* cosine (`vec_distance_cosine`), so they match Postgres, but the *candidate set* is still picked by L2. For
  unit-length vectors (mxbai `normalize: true`, Voyage) L2 and cosine give the same order, so nothing differs today.
  An embedder that returns unnormalized vectors would rank differently on the two backends. Fix: `distance_metric=cosine`
  on the vec0 tables, a migration in lockstep plus the three create sites (`db/sqlite/vecSupport.js`,
  `db/sqlite/vectorMeta.js`, migrations-sqlite). The header comment of `db/sqlite/store.js` also says sqlite-vec
  returns cosine distance, which is wrong.

---

## Config — gaps found by the strict value check (#613)

- 2026-12-07 `AI_PROVIDER=deepseek` with no `DEEPSEEK_MODEL` crashes app boot with
  `TypeError: Cannot read properties of undefined (reading 'toLowerCase')` in `resolveReasoningAdapter`
  (`lib/workers/reasoning.js:488`, called from `lib/agent/index.js:140`). The registry has no default for
  `DEEPSEEK_MODEL`. A missing model should be a named config error, not a TypeError.
- 2026-12-08 Boolean keys are read with one literal each (`=== "on"` for `APERIO_AGENT_JOBS`, `APERIO_LITE` and
  others), while the value check accepts `1/true/on/yes`. A key set to `1` or `true` passes the check and stays off.
  `isOn()` in `lib/config-sync.js` is the shared reader; `APERIO_ENABLE_SHELL` uses it, the rest do not yet.

## Lite installer and skills — gaps found by the 2026-12-08 site sync

- 2026-12-08 `.github/lite/assets/uninstall.ps1` offers to delete the model only when it is in `var\models`; models now go to the Hugging Face cache, so it never asks and, unlike `uninstall.sh`, prints no delete command.
- 2026-12-08 `.github/lite/install.txt` still says everything lives in the folder, that uninstall offers to delete the model, names a "Port 31337 already in use" error that no longer appears, and "Settings -> Configuration".
- 2026-12-08 `skills/pdf/SKILL.md` tells the model to run `qpdf` directly, but `qpdf` is not in `ALLOWED_CMDS` (`mcp/tools/shell/command.js:7`) and `run_shell` is off by default. Add it to the allowlist or have the skill use a Node script.

## Standalone MCP — the SQLite path follows the client's working folder

- 2026-12-08 `SQLITE_PATH` defaults to `./.sqlite/aperio.db` and resolves against the process working folder
  (`db/sqlite/store.js:79,127`). `mcp/index.js` loads the repo `.env` but does not change folder, so Claude Desktop or
  `claude mcp add … node /path/to/aperio/mcp/index.js` started from another folder opens a new, empty database there.
  Anchoring the path to the code root is wrong too: the e2e harness and a separate writable runtime root depend on
  the cwd rule (`tests/e2e/helpers/real-app-helper.js:149`). The manual's Connecting steps must set an absolute
  `SQLITE_PATH` (or `cwd`) until the MCP entry knows the runtime root.

## llama.cpp — header KV math still drives two readouts (#609)

- 2026-12-07 `machineCapacityPct` (`lib/providers/index.js`, the boot "% of RAM capacity" line) and `mainPlusVlmFit`
  (`lib/helpers/llamacpp/vlm.js`, picks `models-max = 1` swap mode) still use the GGUF-header KV bytes/token. On
  gemma-4-E4B that is 168 KiB/token; llama-server allocates 16 KiB/token plus 40 MiB (measured). Boot says 32% of RAM
  where the real figure is about 14%, and swap mode can start when both models fit.

## Context trim — what the whole-turn cut leaves open (#610)

- 2026-12-08 `ragStore` (`lib/context/ragStore.js`) keeps one embedding per trimmed user/assistant pair for the life of
  the socket, with no cap. Before #610 it was fed only on a summarize; now every trim feeds it, so a very long chat
  grows Node RAM by one vector per pair. Its duplicate check is a linear scan too. Cap it (oldest out) when a long
  Pi session shows the growth.
- 2026-12-08 After a trim, the sticky tool/skill pin (`turn-planner.js`) sees only the kept turns: `untrimmedMessages`
  is now the same, cut array. A tool used only in a dropped turn no longer holds the pin. v2 behaves the same.

## CI — failing checks found by the 2026-12-09 workflow audit

- 2026-12-09 `tests/integration/docs/capability-exam.test.js` fails on master: it expects section max 8 at index 9 of `docs/exam/capability-exam.html`, the page says 5 (changed in 803c0c4a). A red Codecov run on a push blocks `(cd) Release` and `(cd) GitHub Pages`. Fix the page or the test, whichever is right.
- 2026-12-09 `(ci) install matrix` full suite fails on `macos-latest` in the path tests (`tests/integration/routes/paths.test.js` and peers: `/private/var/folders/...` temp paths, "Write not allowed", AP4 probe). The same suite is green on a local Mac. The run is now weekly (Sunday 03:17 UTC), not nightly.

## Tests — flaky under full-suite load

- 2026-12-07 `tests/e2e/real-app/real-app-ws.test.js` T45 (three overlapping chats) failed once in `npm test`
  ("First turn was superseded": completed, expected interrupted) and passed 3 of 3 runs alone. Timing race.

## Tests — the suite writes into the repo's `var/`

- 2026-12-07 One `npm test` run creates files under the real `var/`: `var/handoffs/aperio-handoff-*` (the folder holds
  123), `var/sessions/<uuid>.json`, `var/llamacpp/<uuid>.log`, `var/roundtables/aperio-manifesto-test-manifesto.md`.
  Sources include `tests/integration/workers/roundtable.test.js` and `tests/integration/terminal/protocol-parity.test.js`.
  `var/` is gitignored, so nothing reaches git, but each run leaves stray state; the tests should write under a
  `mkdtemp` runtime root.

---

## Intentional deferrals

These are intentional deferrals. Do not "fix" them without discussion.

| Item | Status | Blocked on |
|------|--------|------------|
| CSP headers disabled | Resolved: Helmet CSP is enforced by default; use `APERIO_CSP=report` for rollout diagnostics | — |
| `tree-sitter` pinned at `^0.24.7` | Cannot upgrade to 0.25+ (ABI 15) | `tree-sitter-wasms` must ship ABI-15 grammar builds |
| A graph read can briefly see one file or document mid-rebuild (`lib/codegraph/backends/sqlite.js` `reindexFile()`, `lib/docgraph/backends/sqlite.js` `reindexDocument()`) | Permanent and accepted (S2.1, 2026-10-22): the write loops yield to the event loop so indexing cannot freeze the server, which means a file's symbols and its edges are no longer written in one event-loop turn. There was never a transaction around them — each statement already autocommitted, so a crash mid-file always left exactly this state; yielding only makes the window reachable by a reader. A query that lands in it sees a momentarily thin file instead of a server that stopped answering for three seconds. Do not "fix" by holding a transaction across the yields: better-sqlite3 transactions must be synchronous, and a manual `BEGIN`/`COMMIT` spanning awaits would fold any other writer's statement on the shared connection into this transaction | Deliberate trade-off — nothing to unblock |
| `run_node_script` / `run_python_script` are registered unconditionally and are not in `CONFIRMABLE_TOOLS`, so a clean turn can `write_file` a `.js` file and run it with no confirm click and `APERIO_ENABLE_SHELL` unset (`mcp/tools/shell.js:640,652`; the one `SHELL_ENABLED` check is at `:519`, inside `runShellHandler`) | Permanent and accepted (2026-10-30). **Do not "fix" this by implementing #456** — its 2026-08-15 resolution (gate at registration + join `CONFIRMABLE_TOOLS`) was overruled nine days later by commit `1d1b4ccb`, *"docs(security): record ungated script execution as a decision, not a gap"*, which wrote `SECURITY.md:41-79`. Eight bundled skills build output by writing a script then running it, and both runners ship in the default `file-generate` profile (`lib/agent/tool-profiles.js:109`), so a gate leaves a fresh install unable to produce a deck or a document until the user edits `.env`. Only #456 part 4 was kept and shipped (`write_file` writes through `gatedWrite()`, which refuses secret files, `lib/routes/paths.js`). Confirm-once-per-session was weighed on 2026-10-30 as the one option `SECURITY.md`'s "several clicks per document" objection does not cover, and **declined** for the 2026-12-15 launch: the posture is already stated plainly and in public, and the time goes to #467's missing capability note instead. #456 is superseded, not outstanding | Nothing to unblock — the posture is the decision, documented at `SECURITY.md:41-79` |
| `ensureLlamaCpp` adopts any llama-server on `LLAMACPP_PORT` (`isLlamaServerPid` checks the process name only), so a second session on the same port can have its server reused or replaced | Kept on purpose (developer decision 2026-12-07, #609): the adopt flow lets `chat:local`, the bench scripts and wiki regenerate share one server and reuses a server left by a crash with no reload. Only matters when two sessions share one port | Nothing to unblock — give each session its own `LLAMACPP_PORT` |
| A v1-era `extraction` row whose connection string is edited before the new build's first touch stays orphaned (`lib/db-connect/extraction.js`) | Permanent: the old identity is gone the moment the process restarts with a new connection string, and a one-way hash can't be inverted. Fails closed on purpose (rejects rather than silently adopting an arbitrary path). 2026-08-22: error message now names the stranded file for manual recovery (`reservedExtractionNameError()`) | Unrecoverable by design — nothing to unblock |

## Investigated and rejected

Not deferrals — these were built, measured, and found not to work. Do not re-attempt the same
approach without new evidence; a different mechanism may still be worth trying.

| Item | Finding | Evidence |
|------|---------|----------|
| Memory compaction via deterministic filler-phrase rewriting (issue #286, `/caveman-compress` borrow) | Real Aperio memory content contains no removable conversational filler — 0.00% token savings measured against both the capability-exam corpus and every real row in the dev DB. Content is terse, third-person, LLM-extracted fact/decision prose, not chat-log/verbose-note text the technique targets. Confirmed independently via gzip compressibility (real content compresses worse than filler-laden control text of the same length). A model-based paraphrase pass was considered and rejected on cost/latency grounds for content this short (a few sentences per memory); might be worth revisiting only if memory content shape changes to hold much longer text (paragraphs/documents). | CHANGELOG.md Unreleased entry, issue #286 closing comment |
