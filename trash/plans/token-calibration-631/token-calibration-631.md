# Token estimate calibration (#631)

## Objective
Correct the `ceil(chars / 3)` token guess with the real input count each provider sends back, one ratio per conversation, so tool caps, offload, history trim and token numbers stop being ~30% wrong.

## What the code does today (read 2026-12-09)
- One counter: `estimateTokens` / `headTailByTokens` in `lib/memory/tokenCount.js`.
- Warnings / handoff / summarize signals use the real count (`hwm`).
- **History trim itself does not.** `fitHistory` (`lib/context/trim.js`) decides with `estimateTotalTokens` (the guess). So the trim *drop* is guess-based today, and this change makes it more correct.
- `tokenHWM` lives inside each provider loop, so it resets every turn. The conversation object that lives across turns is the `messages` array. `createAgent` already keys per-conversation data on it (`turnCacheByMessages`, a WeakMap).
- llama.cpp preflight already has a per-request ratio from `/tokenize` (`calibratedRequestEstimator`, `lib/agent/providers/llamacpp.js:78`). It multiplies by hand. It will reuse the new scaled `estimateTokens`; its logic stays the same.
- The browser has its own counter: `chars / 4` in `public/scripts/streaming/handler.js:43` and `public/scripts/rendering.js` (user "↑ ~N tokens" chip). See Decision D2.
- `lib/docgraph/chunk.js` has its own `chars / 4`. **Not touched** (needs a re-index decision).

## Diagram
```mermaid
graph TD
  P[prepareModelContext] -->|guess = prefix + messages, unscaled| C[(calibration per messages array)]
  L[provider loop: llamacpp / anthropic / deepseek / gemini] -->|after stream: real input_tokens| O[ctx.observeInputTokens]
  O --> C
  C -->|ratio, EMA + clamp 0.5–1.5| S[scale]
  S --> TB[applyTurnBudget: capStoredToolResults + fitHistory]
  S --> OF[toolResultOffload: limit + preview]
  S --> UI[tool card ~N tok, skills chip, offload tokenCount]
  S --> PJ[projectObservedInputTokens / hwm fallback]
  T[/tokenize preflight/] -.unchanged, exact floor.-> L
```

## Design
1. `lib/memory/tokenCount.js`
   - `estimateTokens(text, scale = 1)` → `ceil(len / 3 * scale)`.
   - `headTailByTokens(text, head, tail, scale = 1)` → cuts at `tokens * 3 / scale` chars.
   - `createTokenCalibration()` → `{ ratio, expect(guess), observe(real) }`. First sample sets the ratio. Later samples: moving average (weight 0.5). Clamp 0.5–1.5. Ignore when guess or real ≤ 0, or no `expect` is pending. Returns the sample so the caller can log it.
2. `lib/agent/index.js`: `calibrationByMessages = new WeakMap()` (per conversation, freed with it). `hookedCtx.observeInputTokens(real)` → `observe` + one log line: `[tokens] provider=… model=… real=… guess=… sample=… ratio=…`. This log is the "measure first" step of the issue.
3. `createPrepareModelContext`: read `ratio`, pass it as `scale` to `applyTurnBudget` and the hwm fallback. Record `expect(prefix + estimateTotalTokens(rendered messages))` unscaled. Skip the record when the request has an image block (images cost tokens the guess cannot see).
4. `lib/context/trim.js` + `lib/agent/turn-budget.js`: optional `scale` through `estimateMsgTokens`, `estimateTotalTokens`, `capToolResult`, `capStoredToolResults`, `fitHistory`, `applyTurnBudget`, `prefixTokens`, `mcpToolTokens` (cache stays unscaled; scale on the sum). Default 1, so callers that pass nothing do not change.
5. `lib/context/toolResultOffload.js`: read `context.tokenScale` (default 1) for `tokenCount` and the preview cut. `artifactContext` gets a `tokenScale` getter from the calibration.
6. Providers (`llamacpp`, `anthropic`, `deepseek`, `gemini`): one line after the stream ends: `ctx.observeInputTokens?.(streamUsage.input_tokens)`. Not for `claude-code` / `codex` (aggregate counts, not per request).
7. llama.cpp: skip the sample when preflight dropped skills or compacted the system prompt (the sent request is not the guessed one). `calibratedRequestEstimator` reuses `estimateTokens(text, ratio)`. `/tokenize` path and the `nearBudget` check stay on the raw guess (safe side).
8. UI numbers from the server: `summarizeResult` tool-card size and the `skills_matched` chip take the scale. `getStartupBreakdown` and attachments stay raw (no conversation yet).

## Model recommendation
Opus 5.5 (this session). Fragile zones (`lib/context/`, `lib/agent/`), 4 providers, harness. Est. ~400k in / ~40k out. Local models are not a fit for a cross-module fragile-zone edit.

## Steps (tests in `token-calibration-631-tests.md`)
1. tokenCount: scale param + `createTokenCalibration`. Works when T1 group is green.
2. trim / turn-budget scale threading. Works when T2 is green and old turn-budget tests pass unchanged.
3. Offloader `tokenScale`. Works when T3 is green.
4. Agent wiring (WeakMap, observe, expect, log, UI numbers). Works when T4 is green.
5. Provider one-liners + llama.cpp skip + `calibratedRequestEstimator` reuse. Works when T5 is green.
6. Harness: mock provider gets an optional scripted `usage`; new scenario "a real input count smaller than the guess moves the offload limit". Works when `npm run test:harness` is green with the new test.
7. Full gates: `npm run test:unit`, `test:integration`, `test:harness`, `npm run dup:check`, `npm run lint`.
8. Live: isolated llama.cpp run (scratch DB, non-default port, cleaned up). English, Bulgarian, code turns. Works when every request after the first has `|ratio·guess − real| / real ≤ 10%` in the `[tokens]` log.

## Risks
| Risk | Mitigation |
|---|---|
| One odd request (images, compaction) swings the ratio | skip those samples; clamp 0.5–1.5; moving average |
| Ratio < 1 lets more text in → real overflow | `/tokenize` preflight stays the exact floor; hwm signals unchanged |
| Mixed languages in one conversation (English then logs) | average follows within 1–2 hops; ±10% check per language in the live run |
| Scale threaded wrong → silent drift | default `scale = 1` everywhere; unit tests pin scaled and unscaled paths |
| Concurrent conversations share one agent | state keyed on the `messages` array, not module state |
| Harness event shapes change | no event renamed; only numbers scale; harness run |

## Decisions for the developer
- **D1 — cloud provider check.** The issue says "llama.cpp and one cloud provider". Your done list says llama.cpp only. Option A: llama.cpp live only, cloud covered by unit tests (recommended: no API cost). Option B: also one live DeepSeek run (needs `DEEPSEEK_API_KEY`).
- **D2 — browser `chars / 4` counter.** Option A: leave it, log to A2D (recommended: keeps the change in the server fragile zones). Option B: send `ratio` in `stream_end` and use it in the browser.

## Doc updates
- `CHANGELOG.md` Unreleased: "Token guesses now self-correct from the provider's real input count (#631)."
- `id/reference/architecture.md` if it names the chars/3 rule (check with sync-documentation).
- `A2D.md`: browser counter (if D2 = A). docgraph entry stays.
