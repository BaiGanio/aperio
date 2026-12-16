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
- 2026-12-07 `APERIO_ENABLE_SHELL` is Tier-1, so the Settings UI can turn on host command execution. Consider Tier-0 or a UI confirm step.

## Local models

- 2026-12-16 With `VISION_PROVIDER=cloud` or `off`, a llama.cpp main model still loads the local VLM next to it. Skip the VLM in the preset when vision is not local (`lib/helpers/llamacpp/preset.js`).
- 2026-12-13 `listCachedModelRepos` does not look in quant subfolders, so the setup wizard does not list models like `unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS` (`lib/helpers/modelCache.js`).

## Performance

- 2026-10-22 `lib/docgraph/indexer.js` imports all five document parsers at startup, but only the in-process fallback needs them. Use a dynamic import there. Measure startup before and after.
- 2026-08-02 Any context trim clears the whole `doc_batch` dedup cache. If re-reads show up in profiling, clear only the entries that left the window.

## Token guess (#631)

- 2026-12-09 Run one live DeepSeek conversation (English, Bulgarian, code) and check the `[tokens]` log: `off=` within ±10 % after the first request. Only llama.cpp was measured live. (`lib/agent/index.js` `logInputTokenSample`)
- 2026-12-09 The browser has its own `chars / 4` guess for the "↑ ~N tokens" chip. It could use the server ratio from `stream_end`. (`public/scripts/streaming/handler.js`, `public/scripts/rendering.js`)
- 2026-12-09 The first request of each conversation still uses the plain guess (+30–37 % live). A per-model start ratio from the last conversation would fix it. (`lib/memory/tokenCount.js`)
- 2026-12-09 `tests/harness/README.md` section 5 counts (28 tests, 12 scenarios) are stale; add `calibrated-offload` / `uncalibrated-offload` to its table.

## Code duplication

- 2026-12-07 `lib/docgraph/chunk.js` has its own `chars / 4` token guess. Moving it to `lib/memory/tokenCount.js` changes chunk size and needs a re-index decision. Related: #631.

## Refactor

- 2026-12-09 Anthropic and Gemini have no tool-repeat breaker (3 identical tool calls in a row); DeepSeek and llama.cpp do. After #644 group C it is one flag: `turn.afterToolPass(messages, { repeatBreaker: true })` (`lib/agent/providers/turn-kit.js`).

- 2026-10-30 `lib/agent/index.js`: `createAgent()` is one big closure with shared mutable state. Before any split, hoist that state into an explicit object, with `npm run test:harness` green at each step.
- 2026-10-30 `SqliteStore.init()` (`db/sqlite/store.js`) is a separate lifecycle concern. Move it to `db/sqlite/bootstrap.js` as its own step, with the contract suite on both backends.
- 2026-10-24 `lib/terminal/ui.js` and `lib/utils/chat-utils.js` still write to `process.stdout` directly. Thread the injectable `out` through them (~40 call sites).

## UX

- 2026-12-11 Escape opens the Settings panel when it was never opened before: `panel().style.display` is empty, not `"none"` (`public/scripts/settings-panel.js:175`).
- 2026-12-04 Two separate controls: "model thinks" (`LLAMACPP_THINKING`) and "show thinking" (display only). Today users read the reasoning button as the first. Needs a standalone UI preview first.
- 2026-10-24 Terminal event output (`lib/emitters/cliEmitter.js`, `lib/terminal/confirm.js`) is English only. Plumb `resolveStrings(lang)` in.
- 2026-10-22 `saveAll()` PUTs in `public/scripts/settings-overlay.js` have no timeout. A wedged server leaves the save button spinning. Use the same `AbortController` shape as `load()`.

## Audit tooling

- 2026-08-23 `checkLensBudget`'s default `isLocalModel` (`audit/scripts/slice-execution.js`) trusts the record's own `provider` field. Inject a roster-backed classifier.

## Platform

- 2026-12-11 `docs/guides/k8s.html` describes the old webhook setup. Now: `id/reference/aperio-live.md`.
- 2026-12-11 Local Aperio runs on port 31337 (`npm run start:local`), but the dev Keycloak realm and `docs/briefs/accounts.md` know only `http://localhost:3000`. Ask the platform to add `http://localhost:31337/auth/callback`; until then a dev-realm reset loses it.
- 2026-12-16 Build `POST /api/vision/extract` and `POST /api/documents/resolve`, the scoped `APERIO_SERVICE_TOKEN`, and the read-only `/intake` mount. Contract: `docs/briefs/bgapi-aperio.md`.
- 2026-12-09 Many users on one server need one memory store per user. Today all logged-in users share one memory. Out of scope in `docs/briefs/accounts.md`, so it needs its own platform plan before aperio.live opens to more than the owner.

## Test dashboards

- 2026-12-08 `tests/docint` and `audit/tests` are on no dashboard: no `:ci` script writes their JSON and `scripts/generate-all-dashboards.js` has no generator for them.

## Public site (docs/)

- 2026-12-08 Tour pages for models outside the catalog (`docs/tours/model-gemma4-12b.html`, `model-llama3.1-8b.html`, `model-qwen3-30b-a3b.html`, `model-small-local.html`): retire, keep, or replace.
- 2026-12-08 `docs/index.html` says 74 tools / 14 groups, but ~20 tools and the Self-Wiki and Extraction groups have no card.
- 2026-12-08 Lite taglines on `docs/index.html` ("no terminal", "double-click") are true only on Windows.
- 2026-12-08 Drill counts disagree: `docs/exam/capability-exam.html` says 129, the `docs/guides.html` card says 65.
- 2026-12-08 `docs/evaluate/coding-assistant.html` Task 5 asks the model to add a code comment. This conflicts with the no-comments rule.
- 2026-12-08 `docs/tours/model-small-local.html:44` has three junk nav items.
- 2026-12-08 `docs/guides/k8s.html` is written for "webhook off". Revert steps A/C when the notify step comes back.
- 2026-12-15 Navbar on `docs/index.html` is 48 px left of center (links center between logo and controls) and wraps to 3 rows near 1100 px wide. A two-level layout fixed both in preview, but the developer wants the navbar as it is for now.
- 2026-12-15 Site moved to `https://www.aperio.live`. Old `baiganio.github.io/aperio` links still redirect, but update them: `README.md`, `public/help.html`, `public/index.html`, `public/scripts/db-connections-panel.js`, `db/memory-seed-lite.js`.
