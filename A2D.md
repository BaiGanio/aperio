# Agents 2 Developer (A2D)

Suggestions, recommendations and housekeeping from AI sessions to the developer.
What is broken or hanging goes in `id/reference/tech-debt.md`.

**Rules for agents:** log an off-path idea here in one line, announce it in one line, do
not ask. One line per entry: date, what, where. No stories: put the details in
the issue. Delete an entry when it is fixed or becomes an issue or a plan.

```markdown
## <Topic>

- <YYYY-MM-DD> <suggestion> — <why> (`path`)
```

## Release and branches

- 2026-10-22 Fold the useful parts of the v0.68.0 README (`git show v0.68.0:README.md`) into master's README or `docs/advanced-guide.md`. Refresh, do not restore as-is.
- 2026-10-22 `scripts/release-bump.js` reads `feat!:` as a minor. Decide if `!` means major before v1.
- 2026-12-09 Secrets `CODACY_PROJECT_TOKEN`, `SONAR_HOST_URL`, `SONAR_TOKEN` are used only by workflows in `dropped/`. Delete them by hand (GitHub → Settings → Secrets) if those stay dropped.
- 2026-10-22 `CONTRIBUTING.md:15-18` still advertises the bounty scheme, but its workflows are parked in `dropped/`. Reword, or close discussion #22.

## Config

- 2026-10-22 Five indexing tunables are module constants, not `lib/config.js` keys: `DEFAULT_SLICE_MS`, `DEFAULT_CHECK_EVERY` (`lib/helpers/timeSlice.js`), `IDLE_TERMINATE_MS`, `MAX_CONSECUTIVE_FAILURES` (`lib/helpers/extractorPool.js`), `RESOLVE_BATCH` (`lib/codegraph/backends/sqlite.js`). Needs `npm run gen:env`.

## Performance

- 2026-10-22 `lib/docgraph/indexer.js` imports all five document parsers at startup, but only the in-process fallback needs them. Use a dynamic import there. Measure startup before and after.
- 2026-08-02 Any context trim clears the whole `doc_batch` dedup cache. If re-reads show up in profiling, clear only the entries that left the window.

## Code duplication

- 2026-12-07 `lib/docgraph/chunk.js` has its own `chars / 4` token guess. Moving it to `lib/memory/tokenCount.js` changes chunk size and needs a re-index decision. Related: #631.

## Refactor

- 2026-10-30 `lib/agent/index.js`: `createAgent()` is one big closure with shared mutable state. Before any split, hoist that state into an explicit object, with `npm run test:harness` green at each step.
- 2026-10-30 `SqliteStore.init()` (`db/sqlite/store.js`) is a separate lifecycle concern. Move it to `db/sqlite/bootstrap.js` as its own step, with the contract suite on both backends.
- 2026-10-24 `lib/terminal/ui.js` and `lib/utils/chat-utils.js` still write to `process.stdout` directly. Thread the injectable `out` through them (~40 call sites).

## Agent

- 2026-12-17 Save workflow steps as structured data (tool names + purposes), not free text, so replay does not depend on the model reading prose (`lib/agent/workflow-detection.js`, `lib/agent/workflow-replay.js`).
- 2026-12-17 The web UI shows no `workflow_suggestion`, `workflow_replay` or `plan_*` event; only the terminal shows the first two. Needs a standalone preview first (`public/scripts/`).

## UX

- 2026-12-04 Two separate controls: "model thinks" (`LLAMACPP_THINKING`) and "show thinking" (display only). Today users read the reasoning button as the first. Needs a standalone UI preview first.
- 2026-10-24 Terminal event output (`lib/emitters/cliEmitter.js`, `lib/terminal/confirm.js`) is English only. Plumb `resolveStrings(lang)` in.

## Tests

- 2026-12-24 Fix the tests behind the list that `npm test` prints at the end ("The test box blocked …"): Docker, `openrouter.ai`, `git status` lock, `:memory:.ses` in the repo, model cache — against the Mocking Policy (`scripts/test-box.js`)
- 2026-12-24 `test:e2e`, `test:e2e:real`, `test:skills`, `test:store`, `test:memory` and other scripts that call `node --test` directly run outside the test box (`package.json`)
- 2026-12-24 Delete `vms/mac/`, `vms/win/` and their tests if Parallels stays unused — the developer said so (`tests/integration/vms/`)

## Audit tooling

- 2026-08-23 `checkLensBudget`'s default `isLocalModel` (`audit/scripts/slice-execution.js`) trusts the record's own `provider` field. Inject a roster-backed classifier.

## Platform

- 2026-12-11 Local Aperio runs on port 31337 (`npm run start:local`), but the dev Keycloak realm and `docs/briefs/accounts.md` know only `http://localhost:3000`. Ask the platform to add `http://localhost:31337/auth/callback`; until then a dev-realm reset loses it.

## Test dashboards

- 2026-12-08 `tests/docint` and `audit/tests` are on no dashboard: no `:ci` script writes their JSON and `scripts/generate-all-dashboards.js` has no generator for them.
