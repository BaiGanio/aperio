# llama.cpp stable tool catalog — tests

Plan: `trash/plans/llamacpp-stable-tool-catalog/llamacpp-stable-tool-catalog.md`.

> **Replaced 2026-12-17 by plan A (late tools in the chat template), not built.** The stub catalog below was dropped. What shipped: `ed39375d`, `dc689658`, `cf21b3fa`. Spike: `spike-a.md`. Live check: `results.md`. Design: `id/reference/architecture.md` → "llama.cpp prompt cache".
Run red first: every G1–G6 test is written before the code and must fail on master.

## 1. Coverage map

| Plan step | Test group | Coverage |
|---|---|---|
| Step 0 | G0 Baseline (live) | Breaks classified, re-read tokens and time recorded |
| Step 1 | G1 Unit: compact schema | Strip rules, structure kept, determinism, no mutation |
| Step 2 | G2 Unit/integration: catalog stability | Prefix hash constant across passes, turns, loads, images |
| Step 3 | G3 Unit: tail delivery | tool_search full schema, TURN_CONTEXT injection, no duplicates |
| Step 3b | G3b Unit: system prompt stability | sysHash constant (only if Step 0 requires it) |
| Step 4 | G4 Unit/harness: call gate | Real-schema validation, refusals, hidden-tool rules |
| Step 5 | G5 Unit: warm-up parity | Warm-up and first request share the prefix |
| Step 6 | G6 Unit: fallback + switch | Small window fallback, `dynamic` mode, gen:env |
| Step 7 | G7 Live | Cache reuse, time, exam score |

## 2. Test cases

### G0 — Baseline (live, manual)
- **G0.1 breaks are classified**
  - Setup: Aperio restarted with `APERIO_LOG_CACHE_FINGERPRINT=on`, model `unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS`, a fresh session, the capability exam prompt.
  - Expected: `baseline.md` with one row per request: `toolsHash`, `sysHash`, `f_keep`, `prompt_n`, `cache_n`, prompt-eval ms.
  - Assertions: every request with `f_keep < 0.95` has a cause (tools / system / history); totals are summed.
  - Edge cases: the warm-up request is listed separately; a cancelled request is marked, not dropped.

### G1 — Compact schema (unit, `tests/unit/agent/tool-catalog.test.js`)
- **G1.1 drops prose, keeps structure**
  - Input: schema with `description`, `examples`, `default`, `title` on the root and on every property.
  - Expected: the same `type`/`properties`/`required`, no prose keys anywhere.
  - Assertions: `deepEqual` against a hand-written expected schema.
- **G1.2 keeps value-constraining keywords**
  - Input: `enum`, `const`, `items` (array of objects), `anyOf` with two object shapes, `additionalProperties:false`.
  - Assertions: each keyword survives with the same value; nested descriptions are gone.
- **G1.3 deterministic and pure**
  - Assertions: two calls give `JSON.stringify`-identical output; the input object is deep-equal to a clone taken before the call.
- **G1.4 stub description**
  - Input: a multi-sentence description.
  - Assertions: the first sentence + the fixed "Call tool_search…" hint; an empty description gives only the hint.
- Edge cases: schema with no `properties`; `$ref`/`definitions` (kept or inlined, never dangling); very long enum (kept whole).

### G2 — Catalog stability (unit + provider loop with fake fetch)
- **G2.1 one tools array per session**
  - Setup: `runLlamaCppLoop` with an injected fetch (pattern from `lib/helpers/prefixBench.js`), a scripted turn: tool pass → `tool_search("github")` pass → answer; then a second user turn whose keywords select `database`.
  - Assertions: `requestPrefixHash(body)` is identical for all captured bodies; `body.tools` deep-equal across requests.
- **G2.2 layout**
  - Assertions: always-on tools carry full schemas; every other searchable tool appears exactly once as a stub; order equals registration order.
- **G2.3 inline image does not change the array**
  - Setup: second turn carries an inline image.
  - Assertions: same `toolsHash` as the first turn.
- **G2.4 dynamic mode unchanged**
  - Setup: `LLAMACPP_TOOL_CATALOG=dynamic`.
  - Assertions: today's behaviour (tools grow after tool_search) — guards the fallback.
- Edge cases: zero deferred tools (catalog = core only); the `tool_search` tool itself never appears as a stub; a duplicate tool name across MCP and host tools appears once.

### G3 — Full details at the tail (unit)
- **G3.1 tool_search returns the full schema**
  - Input: catalog mode, query `db_query`.
  - Assertions: result contains the full description and `JSON.parse`-able parameter schema equal to the real one.
- **G3.2 keyword profiles go to TURN_CONTEXT**
  - Setup: user text matching the `github` profile.
  - Assertions: the rendered user message starts with the github tools' full descriptions; `body.tools` unchanged.
- **G3.3 no duplicates**
  - Setup: same profile matched in turn 1 and turn 2.
  - Assertions: descriptions appear once in the kept history.
- **G3.4 re-delivery after trim**
  - Setup: force `fitHistory` to drop turn 1.
  - Assertions: turn 3 re-attaches the descriptions.
- Edge cases: tool_search with an unknown name; a query matching more than `MAX_KEYWORD_MATCHES` tools.

### G3b — System prompt stability (only if Step 0 shows system breaks)
- **G3b.1** a session whose turns match different skills keeps `sysHash` constant; skill text appears in TURN_CONTEXT instead.

### G4 — Call gate (unit + `npm run test:harness` scenario)
- **G4.1 valid stub call runs**: stubbed `read_file` with `{path, offset:10, limit:20}` → handler called once.
- **G4.2 invalid stub call is refused**: `{offset:"ten"}` → no handler call; result names `tool_search read_file`.
- **G4.3 hidden-tool rules hold**: vision tool with an inline image on a vision-capable model → refusal text, no call; shell off → `run_shell` refused; self-memory on a cloud provider unaffected (catalog is llama.cpp only).
- **G4.4 harness**: new scenario in `tests/harness/` — scripted model calls a stub before loading, gets the error, calls tool_search, then succeeds. Whole harness stays green.
- Edge cases: destructive tool (`write_file`) through a stub still hits confirm-before-write; an unknown tool name still gets the unoffered-tool message.

### G5 — Warm-up parity (unit)
- **G5.1** capture the warm-up body and the first real body: same `requestPrefixHash`, same `chat_template_kwargs`, warm-up `max_tokens === 1`.
- Edge cases: model with reasoning off → both bodies send the same thinking setting; warm-up aborted by a real message → no error surfaced.

### G6 — Fallback and switch (unit)
- **G6.1** catalog tokens > `TOOL_SCHEMA_BUDGET_RATIO × contextWindow` (e.g. ctx 8192) → dynamic mode, one log line.
- **G6.2** `LLAMACPP_TOOL_CATALOG` registered in `lib/config.js`; `npm run gen:env:check` green.
- Edge cases: invalid value → default `stub` with a warning; non-llama.cpp providers ignore the key.

### G7 — Live (manual, local model only)
- **G7.1 spike replay**: rerun the spike cases (full / compact stub / not-in-tools) through Aperio's real request builder against an isolated llama-server; compact-stub call parses with typed args; add one nested-schema tool (`db_execute` params array).
- **G7.2 exam rerun** (same setup as G0):
  - Assertions: `toolsHash` constant; `reuseRatio ≥ 0.90` for every request after the first; total prompt-eval ms ≤ 50 % of baseline; exam pass count ≥ baseline.
- **G7.3 Gemma spot check**: one short session on `gemma-4-E4B-it-qat`; `toolsHash` constant, no tool-call parse errors.

## 3. Test execution order

1. G0 (baseline numbers; decides G3b).
2. G1 → G2 → G3 (/G3b) → G4 → G5 → G6 (unit; each needs the previous code).
3. `npm test`, `npm run test:harness`, `npm run test:e2e:real`, `npm run dup:check`, `npm run gen:env:check`.
4. G7 last (live).

## 4. Diagram

```mermaid
sequenceDiagram
    participant M as Model
    participant A as Aperio
    participant L as llama-server
    A->>L: warm-up (catalog + system, max_tokens 1)
    A->>L: turn 1 (same prefix + user)
    L-->>A: call tool_search("github")
    A->>L: + tool result with full schema (tail only)
    L-->>A: call create_github_issue (stub, typed args)
    A->>A: validate against real schema → run (confirm flow)
    Note over A,L: tools block never changes → cache_n grows, prompt_n small
```

## 5. Required setup

- Node test runner (`node --test`), `NODE_ENV=test` for harness and e2e.
- Injected fetch for `runLlamaCppLoop` (see `lib/helpers/prefixBench.js`); no network in G1–G6.
- G0/G7: Aperio with `APERIO_LOG_CACHE_FINGERPRINT=on`; Qwen4 model from `~/.cache/huggingface/hub`; isolated llama-server for G7.1 on a non-default port (e.g. 18731), stopped after the run.
- Scratch dirs only under the OS temp dir or the session scratchpad; nothing left in the repo tree.
