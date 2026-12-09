# Tests: 644-group-c-providers

## Coverage map
| Plan step | Test group | Coverage |
|-----------|-----------|----------|
| 1 | C1 request bodies | deepseek + llamacpp messages/tools exact |
| 1 | C2 event contracts | abort, timeout, open failure, step cap, repeat breaker per provider |
| 2-3 | U1 openai-chat | toOpenAIMessages rules, postChatStream abort/timeout |
| 2,4 | U2 turn-kit | beginPass, endEmpty, emitError, requestFailed, afterToolPass |
| 6 | V live | one llama.cpp turn, isolated boot |

## C1 request bodies (characterization; green before and after)
- **Setup:** mock `globalThis.fetch`; capture the JSON body; one SSE reply with plain text.
- **Input conversation:** user text + PNG image; assistant tool_use with reasoning_content; tool_result with text and image; assistant text.
- **Assert:** deepseek body.messages deep-equals a golden JSON captured from today's code; same for llamacpp (with `vision: true` and `vision: false`). Tools array unchanged.
- **Edge:** image over 32 MiB on deepseek is dropped; assistant tool-only turn has `content: ""` not null.

## C2 event contracts (characterization)
For each of anthropic, gemini, deepseek, llamacpp:
- **abort before a pass:** events end with `stream_end` text "" ; return "".
- **open/request failure:** `stream_start`, `token` "⚠️ <msg>", `stream_end` <msg>; return <msg>.
- **timeout (deepseek, llamacpp):** token "⚠️ Request timeout".
- **step cap:** with limit 2 and a model that always calls a tool, `tool_step_limit` {steps:2, limit:2, model} is emitted once, then a tool-free request is made.
- **repeat breaker (deepseek, llamacpp):** 3 identical tool calls -> `tool_repeat_break`.

## U1 openai-chat (red first)
- `toOpenAIMessages` with deepseek rules and llamacpp rules on the C1 input equals the C1 goldens.
- `postChatStream`: abort -> AbortError; timeout -> error with `isTimeout`; timer cleared on success.

## U2 turn-kit (red first)
- `beginPass` returns null when `getAbort().signal.aborted`; else sets a new controller via setAbort and resets usage, keeping the high-water mark.
- `afterToolPass` emits `tool_step_limit` exactly once at the limit and sets the nudge; with `repeatBreaker` emits `tool_repeat_break` at TOOL_REPEAT_LIMIT.
- `emitError(msg, { started: true })` skips `stream_start`.

## Execution order
C1, C2 (must be green on today's code) -> U1, U2 (red) -> refactor -> all green -> V.

## Required setup
Existing mocks in tests/unit/providers/*.test.js (fetch, logger, SDK). No network, no model, except V.
