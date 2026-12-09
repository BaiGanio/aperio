# #644 group C: merge the 12 copies between the agent providers

## Objective
Remove the 12 jscpd clones in `lib/agent/providers/*` with no change in what the loops send, emit or return, so a fix to the turn loop lands once, not four times.

## The 12 clones (jscpd, 2026-12-09)
| # | Where | What it is |
|---|-------|------------|
| 1-3 | anthropic:73 ↔ gemini:66, deepseek:111, llamacpp:406 | pass prologue: token high-water mark, reset usage, abort check, new AbortController, setAbort |
| 4-5 | anthropic:139 ↔ deepseek:159, llamacpp:518 | error to the UI: stream_start + "⚠️ msg" token + stream_end |
| 6 | anthropic:227 ↔ gemini:203 | after a tool pass: confirm-pending stop, cancel stop, step count, step cap |
| 7-8 | deepseek:20 ↔ llamacpp:199 | POST /chat/completions with abort + timeout |
| 9-10 | deepseek:48 ↔ llamacpp:305 | `toOpenAIMessages` (two versions with different image rules) |
| 11 | deepseek:142 ↔ llamacpp:450 | request failure: AbortError -> empty end; timeout -> "Request timeout" |
| 12 | deepseek:192 ↔ llamacpp:642 | after a tool pass: repeat breaker + step cap with nudge |

## Diagram
```mermaid
graph TD
  A[anthropic.js] --> K[providers/turn-kit.js]
  G[gemini.js] --> K
  D[deepseek.js] --> K
  L[llamacpp.js] --> K
  D --> O[providers/openai-chat.js]
  L --> O
  K -->|createTurn: beginPass, endEmpty, emitError, afterToolPass| E[emitter events]
  O -->|toOpenAIMessages rules, postChatStream| F[fetch /chat/completions]
```

## Design
- `lib/agent/providers/turn-kit.js`: `createTurn({ emitter, getAbort, setAbort, label, provider })` holds the per-turn state the four loops copy today (tokenHWM, streamUsage, cancelled, forceAnswerOnly, answerOnlyNudge, toolSteps, turnStepLimit). Methods: `beginPass()` (clones 1-3), `endEmpty()`, `emitError(msg, { started })` (4-5), `requestFailed(e, what)` (11), `afterToolPass(messages, { repeatBreaker })` (6, 12).
- `lib/agent/providers/openai-chat.js`: `postChatStream({ url, headers, body, setAbort, timeoutMs })` (7-8) and one `toOpenAIMessages(messages, systemPrompt, rules)` (9-10). DeepSeek rules: images only in user messages, 32 MiB cap, tool-result images described as text, empty `reasoning_content` on tool calls. llama.cpp rules: tool-result images re-sent as a user message.
- codex.js and claude-code.js are not in the clone list: no change.

## Model recommendation
Claude Opus 5.5 (this session). About 300k input / 40k output tokens. Fragile coupling (one orchestrator, four loops, one event contract); a local model is not safe here.

## Steps
Tests: `trash/plans/644-group-c-providers/644-group-c-providers-tests.md`.
1. **Pin today's behavior (green before and after).** Loop-level characterization tests per provider with mocked fetch/SDK: the exact request body (messages + tools), and the event sequence for abort, timeout, open-stream failure, step cap, repeat breaker. Works when: they pass on today's code.
2. **Red tests for the new modules.** Unit tests for `createTurn` and `openai-chat`. Works when: they fail (modules missing).
3. **openai-chat.js.** Move `postChatStream` and `toOpenAIMessages` with rules; deepseek and llamacpp use them. Works when: step 1 request-body tests stay green; clones 7-10 gone.
4. **turn-kit.js.** Move the pass prologue, error emit, request failure and after-tool-pass into `createTurn`; all four loops use it. Works when: step 1 event tests green; clones 1-6, 11-12 gone.
5. **Delete comments** inside every function changed (AGENTS rule).
6. **Verify.** `test:unit`, `test:integration`, `test:harness`, `dup:check`, then `dup:baseline` (12 fewer). One live llama.cpp turn in an isolated boot (scratch DB, PORT=3917, own LLAMACPP_PORT), torn down after.

## Risks
- **Silent event change** (UI and tier-exam read these events). Mitigation: step 1 pins the event order per provider before any move.
- **Closure state.** The loops mutate `cancelled` from an abort listener and read it later. Mitigation: state lives on the turn object; the listener writes `turn.cancelled`; tested by the abort test.
- **toOpenAIMessages drift.** The two versions differ on purpose. Mitigation: rules object; golden request bodies for both providers in step 1.
- **Log text.** deepseek/llamacpp log "[agent] turn step cap", anthropic/gemini log "[anthropic] ...". See Q1.

## Doc updates
- CHANGELOG: none (no user-visible change), unless Q2 adds the repeat breaker.
- `id/reference/architecture.md`: add the two new provider modules, if it lists provider files.
