# Tests — token calibration (#631)

## Coverage map
| Plan step | Test group | Coverage |
|---|---|---|
| 1 | T1 unit `tests/unit/memory/tokenCount.test.js` | scale, calibration math, clamp, skip |
| 2 | T2 unit `tests/unit/context/turn-budget.test.js` | scaled cap / fit / prefix; default unchanged |
| 3 | T3 unit/integration offloader | scaled limit + preview |
| 4 | T4 `tests/unit/agent/model-context-middleware.test.js` + agent integration | expect/observe per messages array, isolation |
| 5 | T5 provider unit tests | observe called once per request; llama.cpp skip; preflight unchanged |
| 6 | T6 harness scenario | loop-level effect |
| 8 | T7 live llama.cpp | ±10% |

## Test cases
### T1 — tokenCount
- **scale 1 keeps old numbers**: all existing tokenCount tests pass unchanged.
- **scale multiplies**: `estimateTokens("a".repeat(300), 0.75) === 75`.
- **headTail honours scale**: scale 0.5 → head of 10 tokens = 60 chars; emoji never split.
- **first sample sets ratio**: expect(1000); observe(750) → ratio 0.75.
- **moving average**: then expect(1000); observe(1000) → 0.875.
- **clamp**: observe(5000) on guess 1000 → 1.5; observe(100) → 0.5.
- **skip**: observe without expect, real 0, guess 0 → ratio unchanged, returns null.
- **expect is consumed once**: second observe without new expect → no change.

### T2 — trim / turn budget
- `capToolResult(text, max, 0.75)` keeps more text than scale 1 and stays ≤ max scaled tokens.
- `fitHistory` with scale 0.7 does not trim a history that scale 1 trims.
- `applyTurnBudget` without scale = same result as before (regression pin).

### T3 — offloader
- 24k-token-guess text, contextWindow 80k (limit 20k): scale 1 → offloaded; scale 0.75 → not offloaded.
- `originalTokenCount` reports the scaled count.
- Byte limit still triggers regardless of scale.

### T4 — agent wiring
- Two message arrays on one agent: observe on A does not change B's ratio.
- prepareModelContext records an unscaled guess; a request with an image block records none.
- `[tokens]` log line carries provider, model, real, guess, sample, ratio.

### T5 — providers
- Mocked stream with usage → `observeInputTokens` called once per request with that number (llamacpp, anthropic, deepseek, gemini).
- llama.cpp: skill-drop or compaction in preflight → no sample.
- `calibratedRequestEstimator` returns the same numbers as before (existing tests green).
- `measureRequestTokens` call pattern unchanged (no new network calls).

### T6 — harness
- Mock script turn 1 reports `usage.input_tokens` = 0.7 × guess; turn 2 tool result sized between scaled and unscaled limit → not offloaded. Same script without usage → offloaded.

### T7 — live (llama.cpp)
- Isolated run: scratch `SQLITE_PATH`, non-default `PORT`, torn down after.
- 3 turns each: English prose, Bulgarian, JS code.
- Assert from `[tokens]` log: for every request after the first, `|ratio_before × guess − real| / real ≤ 0.10`.
- Edge: first request reports raw guess (expected, documented).

## Results (2026-12-09)
- T1–T6 green. T4 is a harness test ("two conversations on one assistant each keep their own token correction").
- T7 live, gemma-4-E4B, 16K context. First request: +37.3 % / +36.9 % / +29.8 % (plain guess, as expected). After it: English +0.2 %, +0.3 %; Bulgarian −1.2 %, −1.9 %; code +1.7 %. Code turn 2 had no sample: the preflight dropped skill prompts, so the sample was skipped by design.
- Cloud live run (DeepSeek) is not done; logged in A2D.

## Execution order
T1 → T2, T3 → T4 → T5 → T6 → full gates → T7.

## Required setup
- llama.cpp model from `.env` `LLAMACPP_MODEL` (gemma-4-E4B-it-qat).
- Scratch dir for the live run in the session scratchpad; nothing in the repo tree.
