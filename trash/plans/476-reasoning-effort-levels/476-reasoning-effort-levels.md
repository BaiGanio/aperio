# Reasoning-effort levels (issue #476)

Status: plan, not started. Target: Aperio v1. Written 2026-12-13.
Tests: [`../476-reasoning-effort-levels-tests.md`](../476-reasoning-effort-levels-tests.md) — read first, run red before any code.

## 1. Objective

Give the user one setting — `off | low | medium | high` — that changes how much the model actually thinks on every provider that can do it, and says so plainly when a provider cannot, so effort becomes a real, chosen knob instead of six hidden, unrelated ones.

## 2. Where we are today (verified in code, 2026-12-13)

| Provider | Today's knob | Where |
|----------|--------------|-------|
| anthropic | `ANTHROPIC_THINKING_BUDGET` number, 0 = off | `lib/agent/providers/anthropic.js:69,111,116` |
| gemini | `GEMINI_THINKING_BUDGET` number, 0 = off | `lib/agent/providers/gemini.js:61,98` |
| deepseek | `thinking_mode` on/off, v4 only, follows `state.thinks` | `lib/agent/providers/deepseek.js:94` |
| llamacpp | `LLAMACPP_THINKING` on/off → `chat_template_kwargs.enable_thinking` | `lib/agent/providers/llamacpp.js:30,189,442` |
| codex | none for effort; only `CODEX_REASONING_SUMMARY` | `lib/agent/providers/codex.js:231-242` |
| claude-code | `effort: "medium"` hardcoded | `lib/agent/providers/claude-code.js:208` |

The web UI "reasoning" toggle (`public/index.html:69`, `aperio-reasoning` in `public/scripts/settings.js:22-25`) is display-only. It stays that way. This plan does not touch it.

## 3. Design

- **One config key**: `APERIO_REASONING_EFFORT` in `lib/config.js`, section `thinking`, `type: "select"`, options `default | off | low | medium | high`, default `default`.
  - `default` = exactly today's behaviour. No upgrade changes anything until the user picks a level.
- **One mapping module**: `lib/providers/reasoning-effort.js`. Pure, no I/O.
  - `resolveReasoningEffort({ provider, model, level, env })` → `{ requested, applied, params, degraded }`.
  - `params` is the provider-shaped fragment each loop spreads into its request (budget, `thinking_mode`, `chat_template_kwargs`, `-c model_reasoning_effort=…`, SDK `effort`).
  - `degraded` is `null` or `{ reason }` when `applied !== requested`.
- **Read at call time** (same rule as #630): each provider loop calls the resolver per request, never caches the level at boot.
- **Precedence** (provider-specific wins over generic, so no power user loses a setting):
  1. `LLAMACPP_THINKING=off` → `off` on llama.cpp.
  2. `ANTHROPIC_THINKING_BUDGET` / `GEMINI_THINKING_BUDGET` > 0 → that exact number.
  3. `APERIO_REASONING_EFFORT` level.
  4. `default` → today's code path, untouched.
- **No silent no-op**: when `degraded` is set, the turn emits one existing-style notice token (`> ℹ️ …`) once per conversation per (provider, model, level), and logs `[reasoning-effort] requested=… applied=… reason=…`.
- **UI**: the key appears in the existing registry-driven Settings page (section "Extended thinking budgets", renamed "Reasoning effort"). No new visual. A navbar picker is out of scope; if wanted later it needs a standalone HTML preview first (Co-pilot Contract).

### Mapping table (draft — Step 1 verifies every cell against the live API)

| Level | anthropic | gemini | deepseek (v4) | llamacpp | codex | claude-code |
|-------|-----------|--------|---------------|----------|-------|-------------|
| off | no `thinking` | `thinkingBudget: 0` (model may refuse → degrade to its minimum) | `non-thinking` | `enable_thinking: false` | lowest effort the model accepts | lowest SDK effort / thinking off |
| low | budget 2048 | budget 1024 | `thinking` + degrade "on/off only" | on + per-request budget if llama-server has one, else degrade "on/off only" | `low` | `low` |
| medium | budget 8192 | budget 8192 | `thinking` + degrade | as low | `medium` | `medium` |
| high | budget 16384 | budget 24576 | `thinking` + degrade | on | `high` | `high` |

Budgets are a frozen data table inside the module, not tunables: the tunables stay the two existing `*_THINKING_BUDGET` keys (precedence rule 2). Open question for the developer: is that acceptable under "config-driven", or should each level's budget be its own key? Recommendation: keep the table — six new keys for one choice is noise.

## 4. Diagram

```mermaid
graph TD
    S[Settings UI / .env<br/>APERIO_REASONING_EFFORT] --> C[lib/config.js registry]
    C --> R[lib/providers/reasoning-effort.js<br/>resolveReasoningEffort]
    O[Provider overrides<br/>LLAMACPP_THINKING<br/>ANTHROPIC/GEMINI_THINKING_BUDGET] --> R
    R -->|params| A[anthropic.js]
    R -->|params| G[gemini.js]
    R -->|params| D[deepseek.js]
    R -->|params| L[llamacpp.js]
    R -->|params| X[codex.js]
    R -->|params| CC[claude-code.js]
    R -->|degraded| N[Notice once per conversation<br/>+ logger line]
    A & G & D & L & X & CC --> M[usage.thinking_tokens + latency]
    M --> V[Step 6 measurement]
```

## 5. Model recommendation

- **Recommended**: a precision cloud model (Claude Sonnet class) for Steps 1–4. Six different provider APIs must be shaped exactly; one wrong field is a 400 on a live turn.
- **Local (llama.cpp)** is fine for Step 5 (config/docs/gen:env) and for running the Step 6 local measurement.
- **Estimate**: ~400k input / ~60k output tokens over the whole plan. Roughly $2–3 on a Sonnet-class model; check `wiki_get("model-selection")` for current prices.
- **Why**: the risk is API-shape correctness across six providers, not volume, so pay for precision once instead of debugging 400s.

## 6. Steps

Each step lists its test group in the companion file. Red first, then green.

1. **Verify the knobs (spike, no code).** For each provider, confirm the current request field and accepted values against its live docs/API at build time: Anthropic thinking budget vs any newer effort field and the `max_tokens > budget` rule; Gemini 2.5 `thinkingBudget` vs Gemini 3 thinking level, and which models refuse budget 0; DeepSeek v4 `thinking_mode`; llama-server per-request reasoning budget (does one exist in our pinned build?); Codex `model_reasoning_effort` values; Agent SDK `effort` values and how to turn thinking off. Update the mapping table in this file.
   *Works when*: every table cell cites a source (doc URL or a recorded live request) and no cell says "probably". Tests: **T0 Spike checklist**.
2. **Resolver module.** Add `lib/providers/reasoning-effort.js` with the frozen table, precedence and `degraded`. Before writing, `rg` for existing level/budget helpers (`thinkingDisabledByConfig`, `enumValue` in codex.js) and reuse or move them — no second copy.
   *Works when*: the unit table test passes for every (provider × level × override) cell and `npm run dup:check` is clean. Tests: **T1 Resolver unit**.
3. **Config key.** Add `APERIO_REASONING_EFFORT` to `lib/config.js` (Fragile zone — developer already approved this plan's scope), rename the `thinking` section title, run `npm run gen:env` then `npm run gen:env:check`.
   *Works when*: the key shows in Settings, saves to the DB overlay, and gen:env:check is green. Tests: **T2 Config**.
4. **Wire the six providers.** Replace each provider's own budget/flag reading with the resolver's `params`; keep `default` byte-identical to today's request. Keep the llama.cpp thinking-timeout retry (`forceSuppressThinking`) winning over the level. Remove the hardcoded `effort: "medium"` in claude-code (`default` keeps sending `medium`).
   *Works when*: each provider's request snapshot matches the table for every level, `default` snapshots are unchanged from master, and `npm run test:harness` is green. Tests: **T3 Provider wiring**, **T4 Degrade notice**, **T5 Regression**.
5. **Docs + changelog.** See section 8.
   *Works when*: the sync-documentation checklist is done. Tests: **T7 Docs review**.
6. **Measure the real effect.** On one local model (current primary llama.cpp model) and one cloud model (Anthropic or Gemini, whichever key is set), run a fixed 5-prompt set at `low` and `high` (and `off`), 3 runs each, isolated scratch DB, non-default port, torn down after.
   *Works when*: on every provider that claims real levels, median thinking tokens at `high` ≥ 1.5× `low`, and `off` reports ~0 thinking tokens; on a degrade-only provider, the notice appears and tokens match the applied level. Numbers go in the issue. Tests: **T6 Live measurement**.

## 7. Risks

| Risk | Mitigation |
|------|------------|
| A provider API changed since this plan (new field names, new effort param). | Step 1 spike re-checks every cell before code; resolver isolates the shapes in one file. |
| Anthropic `max_tokens` must exceed the thinking budget → 400 at `high`. | Resolver returns `max_tokens` with the budget; T3 asserts `max_tokens > budget_tokens`. |
| Changing level mid-conversation breaks the prompt cache (Anthropic invalidates cached messages when thinking params change). | Accept one cache miss per change; say so in the setting's help text; T3 checks the level does not change the cached system/tools prefix hash on llama.cpp (`requestPrefixHash`). |
| Gemini 2.5 Pro (and similar) refuse `thinkingBudget: 0`. | Table maps `off` to the model minimum + degrade notice; T1 covers it. |
| llama-server has no per-request budget → low/medium/high are fake on local. | Degrade to on/off with a notice. Never claim a local win that is not measured (Step 6). |
| Users with `*_THINKING_BUDGET` set see a change. | Precedence rule 2: their number still wins. T1 covers it. |
| Notice spam on every turn. | Once per conversation per (provider, model, level); T4 asserts count = 1 over 3 turns. |
| `default` path drifts during the refactor. | T5 snapshots every provider's `default` request against master. |

## 8. Doc updates (sync-documentation skill)

- `lib/config.js` → regenerated `.env.example` + `docs/config-reference.md` (`npm run gen:env`).
- `CHANGELOG.md` → `## Unreleased` / Added: reasoning-effort levels.
- `FEATURES.md` → one line under providers/thinking.
- `id/reference/architecture.md` → the resolver module in the provider section.
- `id/capabilities.md` (self-knowledge) → only if it lists thinking knobs today; check first.
- Issue #476 → post Step 6 numbers, then close.
