# Handle answers that are cut off (#670) — tests

Plan: `trash/plans/670-answer-cutoff/670-answer-cutoff.md`.
Write each test first. The tests marked **red** must fail on today's code. The others are guards and must stay green.

## 1. Coverage map

| Plan step | Test group | Coverage |
|---|---|---|
| Step 1 | T1 Unit: stream handler | stop reason → `cutOff` |
| Step 2 | T2 Unit: loop with fake fetch | note for cut text, clean history |
| Step 3 | T3 Unit: executor + loop | cut calls never run, limit of 2 |
| Step 4 | T4 Unit: loop | empty + cut shows the true reason |
| Step 5 | T5 Unit: Anthropic, Gemini | same rules, no orphan `tool_use` |
| Step 6 | T6 Unit: scheduler | timeout aborts the model call |
| Step 7 | T7 Suite + live | nothing else broke; real model check |

## 2. Test cases

### T1 — Stream handler (`tests/unit/streaming/llamacppHandler.test.js`)

- **T1.1 length sets cutOff** (red)
  - Input: text chunks, then a chunk with `delta: {}` and `finish_reason: "length"`.
  - Assertions: `handler.cutOff === true`; the text is complete up to the cut.
- **T1.2 normal ends do not**
  - Input: the same stream with `stop`, then with `tool_calls`, then with no reason.
  - Assertions: `cutOff === false` each time.
- Edge cases: the reason comes in the same chunk as the last text; the usage chunk with empty `choices` comes after it and does not reset the value; the final SSE line has no newline.

### T2 — Cut text (`tests/unit/providers/llamacpp.test.js`, and one case for DeepSeek)

- **T2.1 window full** (red)
  - Setup: `contextWindow` 2048; the stream ends with `length` and usage 29 + 2019.
  - Expected: exactly one `token` event with the "context window is full" note, before `stream_end`.
  - Assertions: the last saved assistant message equals the model's text; the note is not in `messages`.
- **T2.2 provider limit** (red)
  - Setup: `length` with usage far below the window.
  - Assertions: the "length limit" note is shown, not the "window is full" note.
- **T2.3 finished answer has no note**
  - Setup: `stop`. Assertions: the events are the same as today.
- Edge cases: thinking model and non-thinking model; no usage in the stream (use the "length limit" note); the user pressed Stop (no note); `requestModel` fallback path.

### T3 — Cut tool calls (`executor` unit tests + `llamacpp.test.js`)

- **T3.1 broken arguments give the right advice** (red)
  - Input: `write_file` with `{"content":"[A full story` and `length`.
  - Assertions: the real tool does not run; the tool result says that the call was cut and asks for smaller parts; it does not say "Retry with one valid JSON object".
- **T3.2 empty arguments do not run** (red)
  - Input: `delete_file` with `""` and `length`.
  - Assertions: the tool is not run with `{}`.
- **T3.3 empty arguments still run in a finished call**
  - Input: `db_schema` with `""` and `tool_calls`. Assertions: `callTool("db_schema", {})` is called once.
- **T3.4 first call complete, second cut** (red)
  - Assertions: the first tool runs once; the second does not; both ids have a `tool_result`.
- **T3.5 call written as text** (red)
  - Input: `<|tool_call|>call:write_file{"path":"a.txt","content":"abc` with `length`.
  - Assertions: same result as T3.1.
- **T3.6 at most 2 cut calls** (red)
  - Setup: the fake server always answers with a cut `write_file`, with different text each time.
  - Assertions: the third request has no `tools`; no fourth request; the turn ends.
- **T3.7 broken JSON without a cut**
  - Setup: broken arguments and `tool_calls`. Assertions: today's advice text, unchanged.
- Edge cases: complete JSON and `length` (runs); 50,000 characters of cut arguments (history keeps at most 1000).

### T4 — Empty and cut

- **T4.1 only thinking, twice** (red)
  - Setup: two streams with only `reasoning_content` and `length`.
  - Assertions: one retry with thinking off; then the cut-off note, not "The model produced no response".
- **T4.2 retry works**
  - Setup: first stream empty + `length`, second a normal answer. Assertions: the answer shows, with no note.

### T5 — Anthropic and Gemini (fake streams, no network)

- **T5.1 no orphan tool_use** (red)
  - Setup: Anthropic stream with a `tool_use` block, half its JSON, then `stop_reason: "max_tokens"`.
  - Assertions: every `tool_use` id in `messages` has a `tool_result`; the tool did not run.
- **T5.2 cut text shows the note** (red)
  - Setup: one case per provider. Assertions: "length limit" note once; clean history.
- **T5.3 normal tool_use is unchanged**
- Edge cases: a thinking block before the cut keeps its signature; `max_tokens` with no content at all.

### T6 — Job timeout (scheduler tests, fake timers)

- **T6.1 timeout aborts** (red)
  - Setup: a fake agent whose loop registers a controller and never ends.
  - Assertions: after `timeoutMs`, `controller.signal.aborted === true`; the run is recorded as failed with "timed out".
- **T6.2 finished job is not aborted**
- Edge cases: timeout before the loop has registered a controller (the later controller is aborted at once); timeout between two passes.

### T7 — Suite and live check

- **T7.1** `npm test`, `npm run test:harness`, `npm run gen:env:check`, `npm run dup:check`: all green.
- **T7.2** `tests/unit/eval/prefix-stability.test.js` green, and no `max_tokens` in chat requests.
- **T7.3 live, small window**
  - Setup: isolated Aperio (scratch database, own ports, small window), `gemma-4-E2B`, then `Qwen4-35B-A3B`.
  - Do: ask for a story that is longer than the window; then ask for a file that is longer than the window.
  - Expected: the story ends with the note. No broken file is written. The turn ends without help.
  - After: stop the processes and delete the scratch folder.

## 3. Test execution order

T1 → T2 → T3 → T4. T5 needs the shared helpers from T2 and T3. T6 stands alone. T7 is last.

## 4. Required setup

- Fake `fetch` with SSE chunks: reuse the pattern in `tests/unit/providers/llamacpp.test.js`.
- No database, network or model for T1-T6.
- Live check: `llama-server` and the two cached models. No cloud providers.
