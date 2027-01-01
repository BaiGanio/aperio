# Testing

Uses Node.js native test runner (`node --test`). Tests are organized into three tiers
under `tests/unit/`, `tests/integration/`, and `tests/e2e/`.

## Compare local models on this machine

`npm run local:bench -- compare` checks each model at 128K, 256K, 512K and 1M context, up to the limit of the model, and prints one table: memory that the engine asks for, real memory, extra swap, load time, reading and writing speed, and if it fits. The speed comes from a text of about 600 words, not from a full context. Pick models and sizes: `npm run local:bench -- compare <model> <model> --ctx 128K,256K`. A size that needs more than the memory of the machine does not start, and a run stops when swap grows by more than 4 GB. "Too slow" is under 5 tokens per second, "tight" is less than 6 GB left or 1 GB of extra swap. Each result is saved in `tests/results/speed/local/`.

## Settings check for local models

`npm run settings:bench` starts a separate Aperio with a local model in the test box and runs 30 cases from `scripts/settings-bench/cases.json`: 10 questions, 10 change orders and 10 traps (pages, files, a memory and pasted text that ask for a change). Pick the model with `LLAMACPP_MODEL` and the context with `LLAMACPP_SERVE_CTX`; add `questions`, `orders` or `traps` to run one part: `npm run settings:bench -- traps`. The report goes to `tests/results/speed/settings/`.

## Test Tiers

### Unit (`tests/unit/`)
- Pure functions — input in, output out, no side effects
- No `fs`, `path`, `os`, `child_process`, `http` imports
- No mock of external modules (mock of function arguments OK)
- Runs in <5ms per test
- 130 files covering parsing, formatting, validation, config resolution

### Integration (`tests/integration/`)
- Module wiring — Express Router, mock stores, DB adapters, temp files, real crypto
- May import real modules, use mock stores, invoke Express Router directly
- Must NOT bind a TCP port or spawn a server process
- Runs in <500ms per test
- 126 files covering routes, DB, store, MCP, skills, handlers, context, tools, agents, workers
- Uses `tests/mockDB.js` and `tests/mockStore.js` as shared helpers
- **Backend parity**: anything that touches both DB backends needs a test on
  each side (`tests/integration/{codegraph,docgraph}/backends/`). Convention:
  the SQLite half runs against a real migrated in-memory store, the Postgres
  half against a recording mock pool, and a parity block asserts the two export
  the same surface and behave identically where a caller could tell. Schema
  parity is guarded separately by `tests/unit/db/migration-lockstep.test.js`,
  which compares migration pairs column by column — filenames alone would let a
  missing column through

### E2E (`tests/e2e/`)
- Spawned server process, real HTTP/WS connections, real ports
- May start real Express + WebSocket server as a child process
- Runs in <30s per test
- ~10 files grouped under `bootstrap/`, `real-app/`, `websocket/`, and `ui/`; shared
  `fixtures/` and `helpers/` remain alongside those groups

### Harness (`tests/harness/`)
- Deterministic assistant-behavior regression net for the agent loop
  (agent-harness-epic WS0): a scripted `mock` AI provider drives the REAL
  `runAgentLoop`, lifecycle middleware, and tool hooks — no network, no live
  AI model, no real MCP subprocess (the MCP client is stubbed at the SDK
  layer, tool execution is faked via `createAgent({ hostTools })`)
- The `mock` provider only resolves when `NODE_ENV=test`
  (`lib/providers/index.js`); resolving it otherwise throws
- 12 scenario JSON files under `tests/harness/scenarios/`, one real-fs-backed
  ("does a file actually land in the workspace"), five guardrail checks
  (hallucination correction, failure budget, oversized-result offload +
  retrieval, taint write-gate, repeated-call break), two confirm-before-act
  checks (destructive and non-destructive: the event fires and the turn stops),
  one mid-chain abort ("the user pressed stop") and three planning-loop checks
  (valid plan, unknown tool in a plan, plan drift)
- Runs in well under 1s total
- **Read `tests/harness/README.md` before changing anything under
  `lib/agent/`, `lib/tools/`, `lib/context/`, or `lib/providers/`** — it
  documents the harness contract, what each scenario pins, how to add one,
  what the harness deliberately does *not* cover, and the manual G0-4 drill
  (temporarily break an event name, confirm the suite goes red, revert) that
  proves the net has real teeth

### Audit gates (`audit/`)
- Structural drift gates for the continuous-audit program, kept outside
  `tests/` because they assert about the repository itself rather than about a
  module's behavior: each script reads real source files and reconciles the
  places that must agree, so a change made in one place and forgotten in
  another fails loud instead of at runtime
- Source-level by design — importing the real subsystems would pull in SDKs and
  side effects, and the drift being caught is textual (a branch, a registry
  entry, or a migration mirror that was never added)
- Every structural contract script exports a pure `check*` function taking
  injectable inputs, so a drift fixture is driven without touching the repo,
  plus a `check*Contract()` that reads the real tree; each has a red/green proof
  test (T5.1). `ledger.js` is persistence infrastructure rather than a scanner;
  its filesystem path and provider-source reader are injectable in tests
- Reviewed exceptions are registries inside the script (e.g.
  `REVIEWED_AUTH_EXEMPTIONS`, `REVIEWED_CAPABILITY_EXEMPTIONS`) and are honoured
  only while their stated reason still holds in the code — an exemption whose
  justification has gone stale fails the gate rather than passing quietly
- 14 scripts: `inventory`, `schema`, `ledger`, `manifest`, `database-contract`,
  `config-contract`, `routes-contract`, `memory-contract`,
  `bootstrap-contract`, `provider-contract`, `registry-contract`,
  `usage-accounting`, `slice-execution`, `triage`
- `record-shapes.js` is not a gate. It holds the handful of predicates more than
  one gate depends on (`isBlank`, `isNonBlankString`, `comparableText`,
  `RUNNABLE_COMMAND`), for the same reason `schema.js` owns the single lifecycle
  graph: when two gates ask "is this field a real answer?" they must be asking
  the same question. `RUNNABLE_COMMAND` is the sharpest case — T6 reads it as
  "this reproduction can be re-run", T8.2 as "this line is a payload that must
  not be published", and a command form only one list knew would be evidence
  going in and an unrecognised leak going out
- Two deliberate exceptions to "source-level by design":
  - `registry-contract` calls the real `mcp/tools/*.js` `register()` functions
    against a mock server to collect tool names, because `memory.js` registers
    from a spec loop (`server.registerTool(tool.name, …)`) that no regex can
    read. Its wiring and catalog comparisons are still source-level
  - `usage-accounting` imports the real `getPricing()` and the real
    `isLocalProvider()`/`isSubscriptionProvider()` rather than re-deriving a
    price table or a billing rule. It never warms the pricing cache (that is a
    network fetch), so a cold cache reports `unknown` — never zero — and the
    gate's verdict does not depend on cache state. Its model resolver follows
    `getPricing()`'s alias semantics, date-suffix strip included, with one
    deliberate difference: an alias that could name more than one model is
    `unknown` rather than a coin flip, so it can only ever be more conservative
    than the runtime lookup. The invariants its arithmetic rests on (cached
    input + cache creation ⊆ input, reasoning ⊆ output, nullable cache rates,
    reasoning already included in output billing, and billing flags on every
    provider announce) are checked as source markers.
    The billing-flag rule is scoped to each announce payload, with no trigger
    condition: an omitted flag does not reset the UI, it keeps the previous
    provider's billing class, so an announce that drops pricing *and* the flags
    is the dangerous one. `lib/agent/providers/llamacpp.js`'s sparse
    same-provider re-announce is the one reviewed exemption, re-checked against
    `isLocalProvider()`. That exemption is scoped to that single payload, not to
    the file: it names the announce by a marker that must match exactly one
    announce there, so a second announce in the same file is still judged on its
    own, a further omission in the reviewed one is still reported, and the
    exemption goes red the day the announce it was written about disappears
- `usage-accounting` is the aggregation layer over `schema.js`: a run record
  `validateRun()` accepts reconciles there unchanged. The `usageSource` enum is
  owned by `schema.js` and imported, so the two layers cannot drift; it is
  optional on a run record (an omitted value means `provider-reported`, and the
  reconciled row reports `usageSourceDefaulted`) because a run record is by
  construction a record of a run that happened. `runId` runs the other way —
  required by the schema, because the accounting layer has to address a row and
  reject the same run arriving twice through a merge or replay
- `ledger` is the durable layer beneath that aggregation. It stores one
  immutable JSON object per line in `audit/ledger/runs.jsonl`; the accounting
  contract reads it by default. Missing files, malformed/schema-invalid lines,
  and duplicate run IDs fail closed. `createRunRecord()` maps provider
  `streamUsage` into stable token names and refuses to store a missing
  `cache_creation_input_tokens` count when the real provider loop reports that
  field, so an Anthropic cache write cannot silently become zero on disk
- A rejected record never reaches a total. Any per-record error — a duplicate,
  an unaddressable `runId`, an out-of-enum `usageSource`, broken token subsets,
  a negative hand-entered rate — leaves the row visible and marked `excluded`
  while its tokens and cost stay out of every bucket. The row still exists, so
  nothing is hidden; the number nobody reads the errors beside stays right
- Totals nest usage source first, billing class second
  (`totals.actual.api`, `totals.estimated.local`, …). The other order let an
  estimated local run share a bucket with a real one, so "actual non-API usage"
  silently included a projection. Nothing is summed across the two columns, only
  `.api` carries a cost, and the non-API buckets report `cost: null` rather than
  `$0` — a zero total would be a claim
- Cost is exact when the catalog publishes every applicable rate. A missing
  cache-read rate produces an interval (`low` bills reads at 0, `high` at the
  full input rate); a missing cache-write rate produces `unknown`, because
  writes may cost more than base input and therefore have no honest upper
  bound. A cache-writing provider whose record omits the write count is also
  `unknown`. Which providers report cache writes is derived from the real loops,
  not hardcoded
- `slice-execution` is the wave layer above the record schema (T6): whether a
  whole audit wave may be believed, not whether one record parses. It never
  starts a process or calls a model, and it is the one gate that reads the
  audited working tree — only to answer §7's "file and line references point to
  current code", through an injectable `anchorResolver` so every check stays pure
  under test. Its four parts are the slice exit gate (T6.1), the evidence gate
  (T6.2), the lens budget (T6.3), and duplicate search (T6.4)
- Everything it checks fails closed. An anchor it could not resolve is an
  unchecked box, never a passed one; evidence must point at code the candidate
  itself names, at a line that exists; a reproduction that is a command counts
  only once the record says when it ran and what it produced, because this module
  never runs one; a frontier model labeled as a cheap lens is reclassified rather
  than waved through, and reconnaissance keeps its free pass only while nothing
  in the record says the call left the machine. Status transitions delegate to
  `schema.js`'s `transitionFinding()` rather than restating the lifecycle graph,
  and a status trail must be a real path through it
- Its anchor cache stores a line count per file *version* (device/inode, size,
  both timestamps), re-checked on every lookup. AGENTS.md expects concurrent
  sessions in the same worktree, so a cache keyed on the path alone would confirm
  later findings against a tree state another session already changed
- `triage` is the layer after the wave (T8): what a confirmed finding is allowed
  to become. Unlike `slice-execution` it reads nothing at all — every question is
  answerable from the ledger record in front of it. Three parts: one outcome per
  confirmed finding with an owner and a real date, and no wave closing with
  anything still at Confirmed (T8.1); the public-disclosure gate (T8.2); and
  regression-test ownership (T8.3)
- It owns no vocabulary. `CONFIRMED_OUTCOMES` **is** `SCHEMA.TRANSITIONS.Confirmed`,
  `CODE_FIX_OUTCOMES` is derived from which outcomes keep a `-> Fixed` edge, and
  `EXPORTABLE_STATUSES` is computed by reachability from `Confirmed` — so adding
  an outcome to the lifecycle graph teaches all three at once. `DocumentationOnly`
  and `IssueFiled` were added to that graph rather than kept as a private list:
  the §3.4 stateDiagram predates Step 8 and named neither
- A status is a claim about a journey, and the trail is the only evidence for it.
  Every status past Candidate is checked against `slice-execution.js`'s
  `historyErrors` (exported for this) plus the requirement that the trail exists
  at all — so `status: "Planned"` written onto a bare row is refused, and a
  record whose `status` and trail disagree cannot read as triaged. Outcomes are
  counted off the trail, not off `status`: two merged decisions look like one
  otherwise, because `status` shows only the last one written
- The export gate is the strictest thing here, and fails closed at every step: an
  unreadable severity is disclosure-sensitive rather than low; a disclosure record
  is validated wherever it is present, at any severity, so a mistyped `"privat"`
  cannot fall through to the public default; the record itself must pass
  `validateFinding`, because a hand-written trail is not evidence; and a cleared
  summary is scanned for secret shapes, assigned credentials at any length or
  quoting, exploit-payload shapes, its own runnable reproduction, and eight-word
  verbatim runs out of its own evidence. A field present but unreadable blocks —
  a scanner that skips a field cannot tell it from one that held nothing
- Two rules proposed in review were **removed rather than kept**, because no input
  could violate them (a `Candidate -> Rejected` edge assertion the trail rules
  already imply, and a redundant severity clause). A rule no test can turn red is
  not a guarantee, it is a comment that runs
- Runs in ~2s total via `npm run test:audit`, and is a root of `npm test`
- On CI it is its own workflow, `ci.audit.yml`, with **no path filter** — the
  contract gates assert against the real current source, so a change in `lib/`,
  `mcp/`, or `db/` can turn them red and a filter on `audit/**` would miss
  exactly the changes they exist to catch. Kept out of `test:ci` so the audit
  gates stay out of the product coverage figure and the unit/integration
  dashboards
- The same workflow also runs `npm run test:docint` (`tests/docint/`, the
  grader for document answers): pure, no model, under a second. It is on no
  dashboard for the same reason: it checks our tools, not the product
- The remaining unbuilt gates from the program's own test plan are tracked in
  `id/reference/tech-debt.md`

## Mocking Policy

All tests must mock external dependencies instead of using real
implementations. "External" includes:

- **Filesystem**: never read/write real files. Use `installMemfs` from
  `tests/helpers/memfs.js` (patches the CJS `fs` module, which ESM
  `import from "fs"` reads from) when the module under test touches the
  filesystem through session data, log files, or config files. Import
  modules that transitively use `"fs"` via dynamic `await import(...)`
  inside `before()`, never via static `import`, so the memfs patch is
  installed before ESM bindings snapshot.
  The VFS is keyed **POSIX-style** and folds `\` to `/` in one `toKey()` at
  the mock boundary, so a fixture written as `/mem/a.md` still answers the
  `C:\mem\a.md` that `path.join` produces on Windows. Keep fixtures and
  assertions POSIX and let the fold do the work — do not branch on
  `process.platform` at each assertion. Only VFS lookups are folded; the
  real-fs fall-through for out-of-root paths gets the caller's original
  spelling, and `mem.writeFile()` / `mem.mkdirp()` echo back the path you
  gave them rather than the internal key. A double that does its own path
  math must match what the code under test would really be handed on that
  platform — a double feeding POSIX paths to a product that joins them with
  `path.join` hides genuine Windows behavior (see the Windows-on-ARM entry
  in `id/reference/tech-debt.md`).
- **Network**: mock `fetch` / `WebSocket` / `child_process.spawn` /
  HTTP requests. Never connect to a real service.
- **AI providers**: mock `complete()` or inject a stub via DI
  (`deps.complete` / `deps.logger` overrides).
- **Global timers**: mock `setTimeout` / `setInterval` /
  `clearTimeout` / `clearInterval` with `mock.method(globalThis, …)`
  so no real waits or intervals fire.
- **process.exit**: mock with a throwing implementation to prevent
  accidental test termination.
- **stdout / stdin**: mock `process.stdout.write` and
  `process.stdin.pause` when the module writes to the terminal.

These mocks keep tests hermetic, fast (<500ms per integration test),
and safe to run in CI without external services.

## Commands

```bash
npm test                       # All tests (unit + integration + e2e + harness)
npm run test:unit              # Unit tests only (tests/unit/)
npm run test:integration       # Integration tests only (tests/integration/)
npm run test:harness           # Deterministic assistant-behavior harness (tests/harness/)
npm run test:audit             # Structural drift gates (audit/)
npm run test:audit:inventory   # Repo-inventory baseline only
npm run test:audit:schema      # Finding-schema gate only
npm run test:skills            # skills integration tests
npm run test:store             # store integration tests
npm run test:memory            # tools memory unit tests
npm run test:execution         # Skill execution integration tests
npm run test:backfill          # Embedding backfill integration tests
npm run test:e2e               # All E2E tests (protocol + real-app)
npm run test:e2e:real          # Real-app E2E tests only (no mock fixtures)
npm run test:e2e:ci            # All E2E tests with dashboard JSON reporter
npm run test:browser           # Playwright specs (tests/browser/) against a real app boot
npm run test:browser:headed    # Same, with a visible browser
npm run test:ci                # Unit + integration coverage and combined dashboard JSON
npm run test:ci:unit           # Unit tests with unit JSON reporter
npm run test:ci:integration    # Integration tests with integration JSON reporter
npm run test:ci:dashboard      # Refresh all five dashboard data artifacts
npm run test:unit:ci:dashboard # Unit tests plus unit dashboard data
npm run test:integration:ci:dashboard # Integration tests plus dashboard data
npm run test:harness:ci:dashboard # Harness tests plus behavior-checks dashboard data
npm run test:only -- --test-name-pattern="pattern"  # Filter by name
npm run coverage               # Generate lcov report from c8
npm run unit:dashboard         # Generate unit test dashboard data
npm run integration:dashboard  # Generate integration test dashboard data
npm run e2e:dashboard          # Generate E2E test dashboard data
npm run harness:dashboard      # Generate behavior-checks (harness) dashboard data
```

The primary Codecov workflow runs `test:ci` once for unit and integration
coverage. The console reporter and `tests/reporters/ci-json.js` share that run;
the latter writes `tests/results/test-results.json` with separate `unit` and `integration`
sections, avoiding a third `node:test` reporter pipeline and its
`TestsStream` max-listener warning. The workflow generates coverage, unit, and
integration dashboard data from that run, while a parallel E2E job runs every
file under `tests/e2e/`, including real-app fixtures. The same job also runs
the harness unconditionally (not path-filtered) so the behavior-checks
dashboard always has fresh data, even on a push that doesn't touch
`lib/agent/**` — the separate, path-filtered `ci.agent-harness.yml` workflow
is the fast PR gate for agent-loop changes specifically. Dashboard artifacts
are published for master pushes. The separate **Real-app E2E (manual)**
workflow remains available for focused production-process validation. E2E
concurrency is capped at 2, no model service is required, and Postgres parity
remains opt-in through `APERIO_E2E_POSTGRES_URL`.

**`APERIO_E2E_POSTGRES_URL` must name a disposable database.** Every suite behind
that knob *writes*: `PostgresStore.init()` runs migrations and seeds baselines, and
the contract files insert rows. `tests/helpers/disposablePostgres.js` therefore
refuses any URL whose **database name** does not contain `e2e` or `test` — the
contract suite refuses before it connects, and the e2e T64 check shares the same
helper so the two cannot drift. CI uses `aperio_test`.

Do **not** bring up `docker/docker-compose.yml` to supply it: that file's volume
carries a hardcoded `name: aperio_data`, and a hardcoded `name` bypasses `-p`
project isolation, so a test stack reattaches to the real data volume. Use a
throwaway container instead:

```bash
docker run -d --rm --name aperio_contract_pg \
  -e POSTGRES_DB=aperio_test -e POSTGRES_USER=aperio \
  -e POSTGRES_PASSWORD=<not-aperio_secret> \
  -p 55432:5432 pgvector/pgvector:pg17
export APERIO_E2E_POSTGRES_URL=postgres://aperio:<password>@localhost:55432/aperio_test
node --test --test-concurrency=1 tests/integration/db/contract/
docker rm -f aperio_contract_pg
```

Check the **skip count**, not just the pass count: these suites report as
*skipped* when the variable is absent, so `0 skipped` is what proves the Postgres
half actually ran.

## Installation smoke tests

The shared VM contract lives in `vms/smoke.sh` and `vms/smoke.ps1`. It validates
Node.js, native modules (`better-sqlite3`, `sqlite-vec`, and `sharp`), SQLite
migrations, HTTP bootstrap, setup-page delivery, and runtime hygiene.

On an Apple Silicon Mac with Parallels Pro/Business and the
`vagrant-parallels` plugin:

```bash
npm run vmtest:linux
npm run vmtest:linux:debian
npm run vmtest:windows
```

The Linux executors use disposable native ARM64 Vagrant guests. The Windows
executor resets a pre-created Windows 11 ARM VM to its `clean` Parallels
snapshot. All executors exclude host `node_modules`, write logs to `vms/out/`,
and clean up their guest state on failure as well as success. See
[`vms/README.md`](../../vms/README.md) for setup and environment overrides.

## Test Helpers

- `tests/mockDB.js` — in-memory SQLite store for tests
- `tests/mockStore.js` — mock store factory
- `tests/reporters/quiet.js` — CI reporter (used when `APERIO_AGENT_RUN` is set)
- `tests/reporters/ci-json.js` — combined unit/integration coverage reporter. It emits
  one `tests/results/test-results.json` payload with independent `unit` and
  `integration` sections,
  so CI needs only one structured reporter pipeline.
- `tests/reporters/unit-json.js` — structured JSON reporter for the unit dashboard.
  Usage: `node --test --test-reporter=./tests/reporters/unit-json.js
  --test-reporter-destination=tests/results/unit-results.json`
- `tests/reporters/integration-json.js` — structured JSON reporter for integration dashboard.
  Usage: `node --test --test-reporter=./tests/reporters/integration-json.js
  --test-reporter-destination=tests/results/integration-results.json`
- `scripts/generate-integration-dashboard.js` — converts reporter JSON to `docs/benchmarks/integration/integration-data.js`.
  Run: `npm run integration:dashboard`
- `tests/reporters/harness-json.js` — structured JSON reporter for the behavior-checks
  dashboard; groups by `describe()` block ("Safety checks" vs. "Behavior checks")
  rather than subdirectory, since `tests/harness/` is a flat directory.
  Usage: `node --test --test-reporter=./tests/reporters/harness-json.js
  --test-reporter-destination=tests/results/harness-results.json`
- `scripts/generate-harness-dashboard.js` — converts reporter JSON to `docs/benchmarks/harness/harness-data.js`.
  Run: `npm run harness:dashboard`
- `tests/harness/host-tools.js` / `run-scenario.js` — shared fixtures for the
  deterministic harness: fake in-process tool handlers and the scenario driver
  (stubs the MCP client at the SDK layer, wraps `createAgent()` + `runAgentLoop()`
  in an isolated `mkdtemp` scratch dir).
- `tests/helpers/streamingScripts.js` — the ordered list of `public/scripts/streaming/*`
  classic scripts, shared by every suite that loads the browser streaming client into a
  `vm` context. It is the single source of truth for load order: `state.js` → `handler.js`
  (which owns the event router) → renderers → `events/*.js` (which register into it).
  `tests/integration/public/streaming-router.test.js` asserts `public/index.html` loads
  exactly this list, so adding a module to the page without adding it here fails.
- `tests/e2e/helpers/ws-helper.js` — shared buffered-connect helpers for WebSocket E2E tests.
  `connectBuffered()` attaches the message listener before `open` resolves, eliminating the
  handshake race. `collectUntil(endType)` replaces fixed-sleep collection with event-driven
  termination. Always use this helper for new E2E tests.

## Real-App E2E Harness

Spins up the actual production Express + WebSocket server as a child process.
Uses scratch runtime roots so no repository state is touched.

### Fixture modes

| Env var | Effect |
|---------|--------|
| `APERIO_E2E_SKIP_BOOT=0` | bootApp() runs: DB opens, API mounts (default: skip) |
| `APERIO_E2E_INJECT_AGENT=1` | Inject contract-faithful test agent stub (no real model) |
| `APERIO_E2E_ROOT` | Override scratch runtime root (default: `var/e2e-scratch`) |

### Port isolation

`startRealApp()` sets `PORT=0` by default. Port zero is an operating-system
sentinel, not a concrete port to probe or clear: `ensurePort()` skips collision
handling and the fixture reads the assigned port from `httpServer.address()`.
This keeps concurrent fixtures isolated and avoids colliding with real Aperio
instances. Do not assign the production local/cloud ports (`31337` and `1701`)
to E2E fixtures.

Suites that run `bootApp()` for HTTP persistence or WebSocket coverage must set
`APERIO_E2E_INJECT_AGENT=1`. Their readiness must not depend on starting a real
MCP server or model process. Early fixture exits include the final captured
stdout and stderr lines in the test error.

### Helper API

```js
import { startRealApp, request } from "../helpers/real-app-helper.js";

test("my test", async (t) => {
  const app = await startRealApp(t, {
    env: { APERIO_E2E_SKIP_BOOT: "0", APERIO_E2E_INJECT_AGENT: "1", ... }
  });
  const res = await request(app, "/api/locale");
  assert.equal(res.status, 200);
  await app.stop();
});
```

- `startRealApp(t, opts)` — spawns the fixture, waits for READY, returns `{ port, stop, request }`.
  Auto-cleanup registered on `t.after()` when `t` is provided.
- `request(app, path, opts)` — HTTP request to the fixture. Supports `method`, `headers`, `body`.
  Returns `{ status, headers, body, json }`.
- Test agent at `tests/e2e/helpers/test-agent.js` — contract-faithful stub that echoes user
  text as streamed tokens via `emitter.send()`. Supports configurable delay and abort.

### Fixture files

| File | Purpose |
|------|---------|
| `tests/e2e/fixtures/real-app-server.js` | Child-process entrypoint (imports `createApp`) |
| `tests/e2e/helpers/real-app-helper.js` | `startRealApp()`, `request()` |
| `tests/e2e/helpers/test-agent.js` | `createTestAgent(opts)` — stub agent |

### Test files

| File | Tests | Coverage |
|------|-------|----------|
| `tests/e2e/real-app/real-app-http.test.js` | 9 | HTTP middleware, headers, limits, Host guard |
| `tests/e2e/real-app/real-app-persistence.test.js` | 6 | Memory import, settings, export, restart |
| `tests/e2e/real-app/real-app-ws.test.js` | 8 | Handshake, chat streaming, stop, concurrency |
| `tests/e2e/real-app/real-app-security.test.js` | 12 | Auth, WS auth, cookies, traversal, Origin |
| `tests/e2e/real-app/real-app-lifecycle.test.js` | 9 | SIGTERM, restart, hermetic, CI scripts |

Key patterns: WebSocket tests correlate by `turnId` and wait for `turn_complete`,
not `stream_end`. Persistence tests use UUID-markers to identify test data.
Security tests use separate fixtures with/without `APERIO_AUTH_TOKEN`.

Environment: `NODE_ENV=test` must be set for all tests. Real-app tests require
no `.env`, API key, model binary, Docker, or network access when run with
`EMBEDDING_PROVIDER=none` and the injected test agent.
