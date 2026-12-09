# Issue #634 follow-up: provider model reads and boolean keys

## Objective
Finish #634: every provider model read goes through one registry helper, a missing model is a named `ConfigError`, and no boolean registry key is read by hand.

## What is already done (commit 96b6e84e, 2026-12-09)
- `resolveProvider` reads cloud models with `configText` (registry defaults). Deepseek with no `DEEPSEEK_MODEL` gets `deepseek-v4-flash`.
- Booleans read with `configOn`. Only one `isOn` exists, in `lib/config.js` (the copy in `lib/config-sync.js` was removed).
- Guard test `tests/unit/lib/config-values.test.js` fails on `process.env.<BOOLEAN_KEY>` reads.

## What is left
1. Five copies of the "which model am I" label read `process.env.LLAMACPP_MODEL` / `process.env.ANTHROPIC_MODEL` by hand. For deepseek, gemini and codex they write the wrong label ("claude-haiku-..." or "claude"):
   - `lib/agent/index.js:926` (handleRememberIntent)
   - `lib/handlers/memory/memoryHandlers.js:170` and `:397`
   - `lib/handlers/wiki/wikiHandlers.js:23` (`modelTag`) and `:208`
2. `resolveProvider` llamacpp branch reads `process.env.LLAMACPP_MODEL` by hand.
3. An empty model is not a named error. `resolveReasoningAdapter(undefined)` still throws `TypeError` if a registry default goes empty.
4. `mcp/index.js:107` reads `APERIO_PROVIDER_LOCAL === "1"` (a boolean registry key; listed as a guard exception).
5. `BOOLY` (`lib/config-sync.js:34`) and `ON_WORDS` (`lib/config.js:600`) hold the same on-words twice.

## Diagram
```mermaid
graph TD
  REG[lib/config.js registry + configText/configOn] --> PM[providerModel name, override]
  PM --> RP[resolveProvider]
  PM --> MT[modelTag]
  MT --> AG[agent handleRememberIntent]
  MT --> MH[memoryHandlers x2]
  MT --> WH[wikiHandlers x2 + self handlers]
  RP --> RA[resolveReasoningAdapter]
  PM -- empty model --> CE[ConfigError: set DEEPSEEK_MODEL]
  REG --> MCP[mcp/index.js providerIsLocal via configOn]
```

## Model recommendation
Claude Opus 5.5 (this session). About 150k input / 15k output tokens. Fragile zones (`lib/config.js`, `lib/providers/`, `mcp/index.js` ctx) need precise instruction-following; a local model is not safe here.

## Steps
Tests for each step: `trash/plans/issue-634-config-reads-tests.md`.

1. **Red tests first.** Write tests T1-T7. Run them. T3, T4, T5, T6 and T7 must fail. Works when: the failures are the expected ones.
2. **`providerModel(name, override)`** in `lib/providers/index.js`. One map: provider -> model key (claude-code shares `ANTHROPIC_MODEL`, llamacpp uses `LLAMACPP_MODEL`). Returns `override || configText(key)`. Empty result throws the existing `ConfigError` (`lib/config-resolver.js:54`) with text `AI_PROVIDER=<name> has no model: set <KEY>`. Every `resolveProvider` branch uses it. Works when: T3, T4 green; existing resolveProvider tests green.
3. **One `modelTag()`.** Move `modelTag` from `wikiHandlers.js` to `lib/providers/index.js`; it returns `providerModel(AI_PROVIDER)`, or the provider name when no provider is set. Replace the 5 copies. Self handlers keep working through the new import. Works when: T5 green, the 4 call sites import one function.
4. **`APERIO_PROVIDER_LOCAL` via `configOn`.** Drop the guard exception. Unset still means false (fails closed). Works when: T6 green and `tests/integration/mcp/index.test.js` green.
5. **One on-word list.** `lib/config.js` exports `ON_WORDS` and `OFF_WORDS`; `BOOLY` is built from them. Works when: config-sync tests green.
6. **Guard for model reads.** Extend the guard test: no `process.env.<provider model key>` read outside an allow-list (llama.cpp engine files, see Risks). Works when: T7 green.
7. **Verify.** `npm run test:unit`, `test:integration`, `test:harness`, `dup:check`, `gen:env:check`. Then one isolated boot (scratch `SQLITE_PATH`, `PORT=3917`, `AI_PROVIDER=deepseek`, no `DEEPSEEK_MODEL`, dummy key). Log must show `deepseek-v4-flash`, no `TypeError`. Clean up the scratch dir and process.

## Out of scope (kept on purpose)
- llama.cpp engine reads of `LLAMACPP_MODEL` (`startLlamaCpp.js`, `preset.js`, `server.js:270`, `setupRoutes.js`, `terminal.js`, `mcp/tools/image.js`). There "unset" is a signal: the engine then picks a model by hardware/profile. `configText` would hide that signal.
- `APERIO_BENCHMARK_RUN`, `APERIO_SUPERVISED`: not registry keys (internal flags; `SUPERVISED` is 3-state).
- `LLAMACPP_CHECK_UPDATES`, `LLAMACPP_THINKING`, `IDLE_SHUTDOWN`, `APERIO_CSP`: `select` keys. The value check accepts only their listed words, so "1" is rejected before it is read. No mismatch.

## Risks
- **Label change.** Memories/wiki saved on deepseek/gemini/codex now get the real model name, not "claude". Old rows keep the old label. Mitigation: this is the fix; note it in CHANGELOG.
- **`modelTag` in the MCP child.** The child needs `AI_PROVIDER` in its env. Mitigation: the child inherits `process.env`; T5 runs the handler path.
- **Import weight.** `wikiHandlers` would import `lib/providers/index.js` (Anthropic + Gemini SDKs). Mitigation: check the MCP child already loads it; if not, put `providerModel`/`modelTag` in a small `lib/providers/model.js` that `index.js` re-exports.
- **`APERIO_PROVIDER_LOCAL` widens.** "on"/"true"/"yes" now also mean local. Unset and "0" stay closed. The spawner always sets "1"/"0".

## Doc updates
- `CHANGELOG.md` under Unreleased (Fixed).
- `id/reference/tech-debt.md`: delete any #634 entry if present.
- No registry key added or changed, so no `gen:env` change expected (run the check anyway).
