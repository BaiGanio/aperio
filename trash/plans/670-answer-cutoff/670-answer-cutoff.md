# Handle answers that are cut off (#670)

Tests: `trash/plans/670-answer-cutoff-tests.md`. Written 2026-12-28. Status: not started.

## 1. Objective

When a model runs out of room in the middle of an answer, Aperio must notice it, tell the user, and never run or blindly repeat a half-written tool call. Today it does not notice.

## 2. Why the fix in the issue is not used

The issue asks for `max_tokens = CONTEXT_OUTPUT_RESERVE` (default 2048) on every chat request.

- The reserve is a **minimum**: history is trimmed so that the answer has at least this much room (`planBudget`, `lib/context/trim.js`). The issue turns it into a **maximum**.
- `max_tokens` counts everything the model writes: thinking, text and tool arguments. A 2048 limit would cut normal thinking turns and every larger `write_file` call, also with 100k tokens free.
- A stop already exists. Context shift is off by default in llama-server, so it stops when the window is full.

The real gap: `finish_reason` is never read in `lib/`. A cut answer looks the same as a finished one.

## 3. Evidence

Measured 2026-12-28 on a separate llama-server (build 13368, `gemma-4-E2B-it-qat`, 2048-token window, no Aperio):

| Case | `finish_reason` | What arrived |
|---|---|---|
| Long story, no `max_tokens` | `length` | 29 + 2019 = 2048 tokens, text ends mid-sentence |
| Thinking, 40-token limit | `length` | only `reasoning_content`, no text |
| Forced tool call, 4-6 tokens | `length` | nothing: no text, no tool call |
| Forced tool call, 8-14 tokens | `length` | tool name + broken JSON, e.g. `{"content":"[A full story` |
| Complete tool call | `tool_calls` | valid JSON |
| Prompt larger than the window | HTTP 400 | clear error, already shown to the user |

The tool cuts were made with `max_tokens`. The full-window cut was measured only for text. The llama-server source sets the same `length` for both.

From the code:

| Place | Today |
|---|---|
| `lib/streaming/llamacppHandler.js` `processLine` | ignores `finish_reason` |
| `lib/tools/executor.js` `parseArgs` | broken JSON → "Retry with one valid JSON object". The model writes the same long call and is cut again, until the step cap (default 10) |
| `lib/tools/executor.js` `parseArgs` | empty arguments → `{}` → **the tool runs** with no arguments, also when the call was cut after its name |
| `lib/agent/providers/anthropic.js` | has `stopReason`, but handles only `tool_use`. After `max_tokens`, a cut `tool_use` block is saved with no `tool_result`. The API needs that pair, so the next message is expected to fail |
| `lib/agent/providers/gemini.js` | ignores `finishReason` |
| `lib/workers/agent-scheduler.js` `withTimeout` | a job that times out is reported as failed, but its model call is not stopped. It can write until the window is full |

## 4. Decision

- **No `max_tokens` on chat turns.** The window is the limit.
- **Read the stop reason** and act on it, once, in shared code.
- **Stop timed-out jobs for real.** A chat user has the Stop button; a job has nobody.
- `CONTEXT_OUTPUT_RESERVE` keeps its meaning. Its help text says that it is a minimum.

Not chosen: a separate setting for the longest answer. It adds a key that most users cannot set well. Add it later only if real chats show endless answers.

## 5. Diagram

```mermaid
graph TD
    R[Model stream ends] --> F{Stop reason}
    F -->|stop / tool_calls| N[As today]
    F -->|length| C[cutOff = true]
    C --> K{What arrived?}
    K -->|text| T[Keep the text<br/>show the cut-off note]
    K -->|thinking only or nothing| E[Existing retry<br/>without thinking]
    K -->|tool calls| P{Arguments complete?}
    P -->|yes| X[Run the tool]
    P -->|no or empty| J[Do not run it<br/>ask for smaller parts]
    J --> Q{Second cut in this turn?}
    Q -->|no| A[Next pass]
    Q -->|yes| S[No more tools<br/>model must answer]
    O[Job timeout] --> B[Abort the model call]
```

## 6. Model recommendation

- **Implementation:** Claude Sonnet 5.6 through the `claude-code` provider. The work is in the agent loop, where small mistakes are silent, so careful instruction-following matters.
- **Size (rough guess):** 500k input tokens, 40k output tokens.
- **Cost:** no separate API bill on the subscription.
- **Live checks:** local models only (`gemma-4-E2B` for speed, then `Qwen4-35B-A3B`). Anthropic, Gemini and DeepSeek are tested with fake streams only.

## 7. Steps

1. **Read the stop reason.** `LlamaCppStreamHandler` keeps `finish_reason` and exposes `cutOff` (true only for `length`). DeepSeek uses the same handler, so it gets this too.
   Works when: `cutOff` is right for `length`, `stop`, `tool_calls` and a stream with no reason. [T1]
2. **Text answers: say that they were cut.** In `finishOpenAIPass` (`turn-kit.js`), a cut final text gets one note in the chat: "⚠️ The answer was cut off because the context window is full. Start a new chat or summarize this one." If the window was not full (a provider limit), the note says "The answer reached the model's length limit. Write 'continue' to get the rest." The note is sent as normal text, like the other fallback notes, so there is no new event and no new UI. It is not saved in the message history.
   Works when: the note shows once, and the saved message holds only the model's text. [T2]
3. **Tool calls: never run a cut one.** When `cutOff` is true:
   - Complete calls before the cut run as today.
   - A call with broken **or empty** arguments does not run. The model gets: "Your call was cut off because you ran out of room. Send less in one call: write the file in smaller parts." It reuses `invalidArgsInput` with its own advice text, so the kept raw text stays at 1000 characters and the room is free again.
   - The same rule holds for a call written as text (`extractTextToolCall` returns `invalidArgs`).
   - At the second cut in one turn, set `turn.forceAnswerOnly` with a nudge that tells the model to explain what is not done.
   Works when: a cut `delete_file` or `write_file` never reaches `callTool`, and a turn has at most 2 cut calls. [T3]
4. **Empty and cut.** The existing empty-answer retry stays. If the retry is also empty and cut, show the note from Step 2, not "The model produced no response".
   Works when: the user sees the true reason. [T4]
5. **Anthropic and Gemini.** Map `stop_reason: "max_tokens"` and `finishReason: "MAX_TOKENS"` to the same `cutOff` and the same shared helpers. For Anthropic, a cut `tool_use` always gets a matching `tool_result`.
   Works when: after a cut tool call, the saved history has no `tool_use` without a `tool_result`. [T5]
6. **Stop timed-out jobs.** The scheduler passes `getAbort`/`setAbort` to `runAgentLoop` and aborts when the time is over.
   Works when: after a job timeout, the model request is aborted and no new pass starts. [T6]
7. **Help text and close-out.** Update the `CONTEXT_OUTPUT_RESERVE` help in `lib/config.js`, run `npm run gen:env`, do the live check, and replace the "Done when" list in #670 (it asks for `max_tokens`).
   Works when: `npm test`, `npm run test:harness`, `npm run gen:env:check` and `npm run dup:check` are green, and the live check passes. [T7]

Order: 1 → 2 → 3 → 4, then 5 and 6 in any order, then 7. Steps 1-4 fix the local-model case and can ship alone.

## 8. Risks

| Risk | Mitigation |
|---|---|
| A provider sends no `finish_reason` | Treat as not cut: today's behaviour |
| The small-parts advice makes a weak model loop | At most 2 cut calls per turn, then a tool-free answer |
| The last answer-only pass is also cut | It is a text answer, so Step 2 shows the note. No new pass starts |
| An existing tool with no arguments is refused | Only when `cutOff` is true; normal empty arguments still work |
| The prompt cache breaks | The request body does not change. `prefix-stability.test.js` stays green |
| `length` has two causes (window full, provider limit) | Compare input + output tokens with the served window. If it is unclear, use the "length limit" note |
| The four provider loops get four copies of the logic | One helper in `turn-kit.js`; `npm run dup:check` |
| The harness uses a mock provider and skips these loops | Test the real loops with a fake `fetch`, as `tests/unit/providers/llamacpp.test.js` does |

## 9. Doc updates

- `docs/config-reference.md`, `.env.example`: through `npm run gen:env`.
- `id/reference/troubleshooting.md`: "The answer was cut off" (ask before writing).
- `CHANGELOG.md`: the release workflow writes it from the commit message.
