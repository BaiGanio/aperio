# Tests — Harness² borrow

Plan: [`harness2-borrow/harness2-borrow.md`](harness2-borrow/harness2-borrow.md). Every group must be red before its step starts.

## Coverage map

| Plan step | Test group | Coverage |
|---|---|---|
| S1 | T1 Always-on budget | size gate, ratchet, trigger lines, prefix stability, tier exam no-regress |
| S2 | T2 Skill lint | name, description, scripts exist, indexed, load value |
| S3 | T3 Tool-error kinds | classifier, hint text, stop after one retry, destructive tools untouched |
| S4 | T4 Office file reopen | xlsx/docx/pptx bad + good fixtures, size cap, fail-open |
| S5 | T5 Verifier order | prompt contains the six checks; live roundtable catches shape + formula |
| S6 | T6 Self lessons | round-trip both backends, reject empty evidence, recall by tag, plain notes unchanged |
| S7 | T7 Facts vs procedures | description snapshot, long-workflow hint, config key |
| S8 | T8 Divergence report | labels, report order, --repeat 1 compatibility |
| S9 | T9 Harness tuner | keep/drop logic, sandbox isolation, validation gate, ledger, branch |

## Test cases

### T1 Always-on budget (`tests/unit/agent/always-on-budget.test.js`)
- **T1.1 size under budget** — Setup: read `id/whoami.md`, `id/capabilities.md`, `id/self-nature.md` the same way `lib/agent/index.js` does (export and reuse its reader, no copy). Expected: joined bytes ≤ `BUDGET`. Assert: `size <= BUDGET`. Edge: `var/id/` overlay is ignored by the test (bundled files only).
- **T1.2 ratchet has teeth** — Setup: temp copy with 1 byte added past budget. Expected: check fails. Assert: helper returns `ok:false` with the size and budget in the message.
- **T1.3 every moved skill has a trigger** — Setup: list of skills S1 created. Assert: each name appears verbatim in `whoami.md`.
- **T1.4 prefix stable** — Existing prompt-prefix / prefix-check tests green with the new files.
- **T1.5 behavior holds (live, local only)** — `node scripts/model-tier-bench.js --repeat 3` on the dev's local model, before and after. Assert: pass rate after ≥ before minus S8 noise; list any case that flipped stable-pass → fail (must be none). Edge: model has small ctx (8k): no case ends with "no output".

### T2 Skill lint (`tests/unit/skills/skill-lint.test.js`)
- **T2.1 real tree passes** — all `skills/*/SKILL.md` pass.
- **T2.2 name mismatch** — fixture folder `foo/` with `name: bar` → fails, names the file.
- **T2.3 empty description** — fixture → fails.
- **T2.4 missing script** — body names `scripts/run.py`, file absent → fails, names the path.
- **T2.5 not indexed** — fixture with broken frontmatter that `loadSkillIndex()` drops → fails.
- Edge: script path inside a code block still counts; a URL that contains `scripts/` does not.

### T3 Tool-error kinds (`tests/unit/tools/schemaCheck.test.js` + harness scenario)
- **T3.1 classifier table** — inputs: `EACCES`, "outside allowed folders", `ENOENT`, "timed out", "not supported", random text → `permission`, `permission`, `not_found`, `timeout`, `missing_capability`, `unknown`.
- **T3.2 hint per kind** — each kind except `unknown` returns one line; `unknown` returns null.
- **T3.3 stop after one retry** — harness scenario: scripted tool times out twice. Assert: model gets the hint, the second identical call trips `repeatedFailure`, loop ends with a report.
- **T3.4 destructive strict** — destructive tool error: no arg-changing hint.
- **T3.5 baseline recorded** — PR body has before/after error counts.

### T4 Office file reopen (`tests/unit/tools/validateWrittenFile.test.js`)
- Fixtures under `tests/fixtures/written-office/`: empty xlsx, xlsx with formula and no cached value, good xlsx, empty docx, docx with `{{name}}`, good docx, pptx with 0 slides, good pptx, 30 MB xlsx.
- **T4.1** each bad fixture → `ok:false` with a message naming the defect.
- **T4.2** each good fixture → `ok:true`.
- **T4.3** big file → skipped (`ok:true`, `skipped:true`) in < 200 ms.
- **T4.4** corrupted zip → fail-open `ok:true` and a log line, no throw.

### T5 Verifier order
- **T5.1** `id/whoami-verifier.md` contains the six check names in order. Added size ≤ 1.2 KB.
- **T5.2 (live, local only)** roundtable on fixture: request "table with columns A,B"; answer has extra column C and a cell `=SUM(...)`. Assert: objections name CONFORMANCE and the value rule.

### T6 Self lessons (`tests/unit/memory/self-lesson.test.js`, both backends)
- **T6.1 round-trip** — `self_remember` with `lesson` → `self_recall` tags `["lesson"]` returns cue, lesson, evidence, verdict.
- **T6.2 reject** — empty `evidence` → error text says "no proof".
- **T6.3 verdict → confidence** — helped 0.8, confounded 0.4, hurt 0.8 (a proven negative), no observed effect 0.5.
- **T6.4 plain note unchanged** — no `lesson` → stored as before (snapshot).
- **T6.5 cloud gate** — on a cloud provider the handler still refuses (local-only rule).

### T7 Facts vs procedures
- **T7.1** `remember` description snapshot contains the fact/workflow guidance.
- **T7.2** `workflow` content over N chars → response has "consider a skill"; at N−1 → no hint.
- **T7.3** `npm run gen:env:check` green with the new key.

### T8 Divergence report (`tests/unit/scripts/model-tier-bench.test.js`)
- **T8.1** `parseArgs(["--repeat","3"])` → `repeat: 3`; default 1; `0` or text → error.
- **T8.2** fake runner results [P,P,P], [F,F,F], [P,F,P] → `stable-pass`, `stable-fail`, `divergent`.
- **T8.3** report lists divergent cases first.
- **T8.4** `--repeat 1` report equals today's report for the same fixture (golden file).

### T9 Harness tuner (`tests/unit/scripts/harness-tune.test.js`)
- **T9.1 keep** — fake probe: candidate +2 cases over noise, no stable-pass lost → kept.
- **T9.2 drop on regression** — +3 cases but one stable-pass → fail → dropped.
- **T9.3 drop under noise** — gain within noise floor → dropped (KEEP_BASE).
- **T9.4 tie → fewer bytes** — two candidates same score → smaller wins.
- **T9.5 validation gate** — candidate with a skill missing its script → retried once, then dropped and logged.
- **T9.6 sandbox isolation** — after a run: `git status --porcelain` shows no change outside the new branch; `var/id` and `var/skills` unchanged (hash before/after).
- **T9.7 holdout hidden** — editor input folder has no holdout case ids.
- **T9.8 ledger + library** — one TSV row per candidate; lesson file only when a `helped`/`hurt` row exists, else NO_ENTRY.
- **T9.9 live smoke (local only)** — 3 cases, `--repeat 2`, local model; finishes, branch created, no stray state.

## Test execution order

T2 → T8 → T1 → T3 → T4 → T7 → T5 → T6 → T9. T1.5 and T9 need T8. T9 needs T2 and T6 format.

## Required setup

- Node per `package.json`; `npm test`, `npm run test:harness`, `npm run test:memory`.
- Postgres via Docker for T6 both-backend runs (isolated project name, no hardcoded volume names).
- Local llama.cpp model for T1.5, T5.2, T9.9 (Ornith-1.0-9B-MTP or gemma-4-E4B-it-qat). No cloud providers.
- Office fixtures built by a script with `exceljs` / `jszip` (already deps), committed under `tests/fixtures/written-office/`.
- Scratch dirs via `mkdtemp`; set DB env vars before any dynamic import.
