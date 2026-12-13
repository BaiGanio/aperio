# Tests — Reasoning-effort levels (#476)

Plan: [`476-reasoning-effort-levels/476-reasoning-effort-levels.md`](476-reasoning-effort-levels/476-reasoning-effort-levels.md)

Rule: write T1–T5 first and watch them fail on master (red). The `default` regression snapshots in T5 are the exception: they must be green on master before any change, and stay green.

## 1. Coverage map

| Plan step | Test group | Coverage |
|-----------|-----------|----------|
| 1 Verify knobs | T0 Spike checklist | every mapping-table cell has a source |
| 2 Resolver | T1 Resolver unit | every provider × level × override cell, degrade flags |
| 3 Config key | T2 Config | registry entry, gen:env, DB overlay, call-time read |
| 4 Wiring | T3 Provider wiring | request body/args per provider per level |
| 4 Wiring | T4 Degrade notice | notice once, log line, no silent no-op |
| 4 Wiring | T5 Regression | `default` byte-identical, harness green, retry path kept |
| 5 Docs | T7 Docs review | checklist |
| 6 Measure | T6 Live measurement | real token/latency effect, local + cloud |

## 2. Test cases

### T0 Spike checklist (manual)
- **Input**: the mapping table in the plan.
- **Expected**: each of the 24 cells (4 levels × 6 providers) has a doc URL or a recorded live request id.
- **Assertions**: no cell contains "draft", "probably" or "?"; llama-server per-request budget question answered yes/no with the pinned build version.
- **Edge cases**: a provider exposes both a budget and a named level → table records which one we use and why.

### T1 Resolver unit — `tests/unit/providers/reasoning-effort.test.js`
- **T1.1 level table**: for each provider and each of `off|low|medium|high`, `resolveReasoningEffort` returns the table's `params`. Assert with `deepStrictEqual` against a fixture copied from the verified table.
- **T1.2 default is inert**: `level: "default"` returns `{ applied: "default", params: null, degraded: null }` for every provider.
- **T1.3 anthropic budget override**: `ANTHROPIC_THINKING_BUDGET=4000` + level `low` → budget 4000, not 2048.
- **T1.4 gemini budget override**: same for `GEMINI_THINKING_BUDGET`.
- **T1.5 llamacpp off wins**: `LLAMACPP_THINKING=off` + level `high` → `applied: "off"`, `degraded.reason` names the override.
- **T1.6 deepseek degrade**: v4 model, level `low` → `thinking_mode: "thinking"`, `applied: "on"`, `degraded` set. Non-v4 model → `params: null`, `degraded` set ("model has no thinking switch").
- **T1.7 anthropic max_tokens**: every level with thinking → `max_tokens > budget_tokens`.
- **T1.8 gemini off refused**: a model on the "cannot disable" list + `off` → its minimum budget, `degraded` set.
- **T1.9 bad input**: level `"HIGH "`, `""`, `"extreme"`, `undefined` → trimmed/lower-cased or treated as `default`; never throws.
- **T1.10 purity**: resolver does not read `process.env` when `env` is passed (pass a frozen object; mutate `process.env` between calls; result unchanged).

### T2 Config — `tests/unit/config/*` (extend the existing registry test)
- **T2.1** `APERIO_REASONING_EFFORT` exists, section `thinking`, type `select`, options exactly `default, off, low, medium, high`, default `default`.
- **T2.2** `npm run gen:env:check` exits 0 after `npm run gen:env`.
- **T2.3 call-time read**: set the key, run one mocked anthropic turn, change it, run a second turn → the two request bodies differ (no boot-time freeze, #630 rule).
- **Edge**: key set in env AND DB → follows #632 newest-change-wins (reuse the existing precedence test helper, do not copy it).

### T3 Provider wiring — extend `tests/unit/providers/{anthropic,gemini,deepseek,llamacpp}.test.js`, add codex/claude-code arg tests where their tests live
For each provider × `off|low|medium|high`, with the existing request mocks:
- **anthropic**: captured `messages.stream` params have `thinking` absent for `off`, `{type:"enabled", budget_tokens}` otherwise, and `max_tokens > budget_tokens`.
- **gemini**: `generationConfig.thinkingConfig` matches the table; `includeThoughts: true` only when budget > 0.
- **deepseek**: body `thinking_mode` matches; non-v4 model body has no `thinking_mode`.
- **llamacpp**: `chat_template_kwargs.enable_thinking === false` only for `off`; the per-request budget field present only if T0 found one. `requestPrefixHash(body)` is equal across all four levels (cache prefix stays stable).
- **codex**: spawned args contain `-c model_reasoning_effort="<value>"` per the table; absent for `default`.
- **claude-code**: SDK `queryOptions.effort` per the table; `"medium"` for `default`.
- **Edge**: `state.thinks` becomes `true` whenever applied level is not `off` (bubble renders); `false` stays for `off`.

### T4 Degrade notice — `tests/unit/agent/reasoning-effort-notice.test.js`
- **Setup**: deepseek v4 mock, level `medium`, three turns in one conversation.
- **Expected**: exactly one `token` event whose text starts with `> ℹ️` and names requested + applied level; exactly one `logger.info` line matching `/\[reasoning-effort\] requested=medium applied=on/`.
- **Edge**: new conversation → notice again (count 1 per conversation); level changed mid-conversation to another degraded level → one more notice; non-degraded level → zero notices.

### T5 Regression
- **T5.1 default snapshot**: for all six providers, the request body/args at `default` equal snapshots recorded on master BEFORE the change (`*.test.js.snapshot` pattern already used by deepseek/llamacpp tests). Green on master, green after.
- **T5.2 thinking-timeout retry**: llamacpp `forceSuppressThinking` retry still sends `enable_thinking:false` even with level `high` (extend `llamacpp-thinking-timeout.test.js`).
- **T5.3** `npm run test:harness` green.
- **T5.4** `npm run test:unit` and `npm run dup:check` green.

### T6 Live measurement (manual, isolated)
- **Setup**: scratch workdir + scratch SQLite DB (env vars set BEFORE import), non-default port, torn down after; current primary llama.cpp model + one cloud key.
- **Prompt set**: 5 fixed prompts (2 arithmetic/logic, 1 code, 1 planning, 1 plain chat). 3 runs per prompt per level.
- **Record**: `usage.thinking_tokens`, wall time to first answer token, total wall time.
- **Assertions**:
  - Real-level providers: median thinking tokens `high` ≥ 1.5 × `low`; `off` median ≤ 5% of `low`.
  - Degrade-only providers: notice shown; `low`/`medium`/`high` medians within run-to-run noise of each other.
  - No 4xx/5xx from any provider at any level.
- **Edge**: if `high` vs `low` is under 1.5× on a real-level provider, the table value is wrong — fix the table, do not lower the bar.
- **Output**: a results table posted on issue #476.

### T7 Docs review (checklist)
- `.env.example` and `docs/config-reference.md` regenerated and committed.
- `CHANGELOG.md` Unreleased entry present.
- `FEATURES.md`, `id/reference/architecture.md` updated; help text mentions the cache-miss cost of changing level mid-conversation.

## 3. Execution order

T0 → T1 → T2 → (T3, T4, T5 in any order) → T7 → T6.
T5.1 snapshots are recorded on master before any code change.

## 4. Diagram

```mermaid
stateDiagram-v2
    [*] --> Resolve: turn starts
    Resolve --> Override: provider-specific key set
    Resolve --> Level: APERIO_REASONING_EFFORT != default
    Resolve --> Today: default
    Override --> Request
    Level --> Request
    Level --> Notice: applied != requested
    Notice --> Request: once per conversation
    Today --> Request: unchanged path
    Request --> [*]
```

## 5. Required setup

- Node per `package.json` engines; `npm ci`.
- No live keys for T1–T5 (all mocked).
- T6 only: llama.cpp model in the HF cache, one cloud API key, a free non-default port, a scratch dir under the session scratchpad (never the repo tree).
