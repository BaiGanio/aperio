# llama.cpp stable tool catalog

Date: 2026-12-17. Status: replaced. Tests: `trash/plans/llamacpp-stable-tool-catalog-tests.md`.

> **Replaced 2026-12-17 by plan A (late tools in the chat template), not built.** The stub catalog below was dropped. What shipped: `ed39375d`, `dc689658`, `cf21b3fa`. Spike: `spike-a.md`. Live check: `results.md`. Design: `id/reference/architecture.md` → "llama.cpp prompt cache".

## 1. Objective

Keep the llama.cpp prompt cache valid for a whole session: offer one fixed tool list (full schemas for always-on tools, compact stubs for the rest) and deliver full tool details at the tail of the chat. This stops the 48–109 s full re-reads that each mid-session tool load causes today, and it keeps on-demand tool loading.

### Why now

- The Qwen4 chat template renders `tools` first, before Aperio's system prompt and the chat.
- Today a tool load appends to the `tools` array (`lib/agent/loaded-tools.js`). The prefix changes at the end of the tools block.
- Qwen4-35B-A3B is hybrid (recurrent layers). llama.cpp cannot keep a partial cache, so it re-reads everything.
- Session `fc9ad93a` (exam run): 3 breaks, 14k / 17k / 29k tokens re-read, about 3.5 min of waiting.

### Spike result (2026-12-17, real Qwen4 model, isolated server)

| Stub shape | Result |
|---|---|
| `{"type":"object"}` (no properties) | ❌ grammar strips all args → `{}` |
| Tool not in `tools` | ❌ model cannot call it |
| **Param names + types, no descriptions** | ✅ `{"path":"/tmp/notes.md","offset":10,"limit":20}`, ints are ints |
| One JSON-string arg | ✅ works, clumsy |
| `tool_choice:"none"` + text parse | ✅ works, no grammar safety |

- Same tools, longer chat: 281 tokens reused, 116 read.
- One tool added: 0 reused, 480 read.
- Compact stubs: about 40 % smaller than full schemas (2 sample tools: 252 vs 430 tokens).
- With a stub present, the model still called `tool_search` first.

Decision: **compact typed stubs** (row 3). The developer keeps on-demand loading; a fixed list of full schemas was rejected.

## 2. Diagram

```mermaid
graph TD
    subgraph Today
      T1[tools: core + loaded full schemas] --> S1[system prompt] --> H1[chat history]
      L1[tool_search loads X] -->|appends X to tools| T1
      T1 -.->|prefix changed| R1[full re-read 48-109 s]
    end
    subgraph Planned
      T2[tools: core full + every other tool as compact stub<br/>fixed for the session] --> S2[system prompt] --> H2[chat history]
      L2[tool_search loads X] -->|full description + JSON schema<br/>as tool result| H2
      K2[turn keyword profiles] -->|full descriptions in TURN_CONTEXT<br/>on the user message| H2
      C2[model calls stub X] --> G2[gate: validate args against REAL schema] --> E2[execute]
      G2 -->|invalid| N2[error: call tool_search X first]
      W2[warm-up] -->|same tools + same template kwargs| T2
    end
```

## 3. Model recommendation

- **Recommended:** Claude Opus 5.5 through Claude Code (subscription).
- **Estimate:** about 1.5 M input tokens (mostly cache reads) and 80 k output tokens over the build session.
- **Cost:** no extra cost on the subscription. At API prices for the Opus class ($5 in / $25 out per M, from `var/pricing-cache.json`; Opus 5.5 is not listed there): about $5–12 with caching.
- **Rationale:** the change sits in a fragile, cross-provider area (`lib/agent/`, `lib/context/`, tool gate) where precise instruction-following matters more than cost. Local Qwen4 is used only for live verification (no cloud models in live tests).

## 4. Steps

Each step lists its acceptance criterion. Detailed tests: `trash/plans/llamacpp-stable-tool-catalog-tests.md` (group ID in brackets).

### Step 0 — Baseline [G0]
- Restart Aperio with `APERIO_LOG_CACHE_FINGERPRINT=on`. Run the capability exam once.
- Record per request: `toolsHash`, `sysHash`, msg prints, `f_keep`, `prompt_n`/`cache_n`, prompt-eval ms.
- Classify every break: tools / system prompt / history.
- **Works when:** `baseline.md` in this folder lists each break with its cause, the total re-read tokens and the time spent. If system-prompt breaks show up (e.g. per-turn skill prompts), Step 3b becomes mandatory.

### Step 1 — Compact schema builder [G1]
- Search the repo first for an existing schema-stripping helper (`rg "description" lib/tools lib/agent`, `zodToJsonSchema` callers). Reuse it or extend it; no second copy.
- Pure function: from a tool's JSON schema, keep `type`, `properties`, `required`, `enum`, `items`, `anyOf`/`oneOf`/`allOf`, `additionalProperties`, `const`. Drop `description`, `examples`, `default`, `title`, `$comment`.
- Stub description: the first sentence of the real description + "Call tool_search with this name for its full instructions."
- **Works when:** G1 unit tests pass; output is deterministic; the input is not mutated.

### Step 2 — Session tool catalog for llama.cpp [G2]
- Build the catalog once per (provider, model, shell-allowed) and memoize it.
- Contents, in fixed registration order: full schemas for `ALWAYS_ON_PROFILES` + core host tools; compact stubs for every other searchable tool.
- In catalog mode the `tools` array no longer depends on: turn planning, `loadedTools`, the inline-image vision filter, or `capToolsForProvider`.
- **Works when:** `requestPrefixHash()` is identical for every request of a session in G2 (multi-pass turn, tool_search pass, second user turn with other keywords, an inline image).

### Step 3 — Full details at the tail [G3]
- In catalog mode, `formatToolSearchResult()` returns, per matched tool: the full description and the full parameter JSON schema.
- Tools that turn planning selects by keywords no longer go into the array. Their full descriptions are attached to the current user message with `attachTurnContext()` (tail, cache-safe), and only for tools not already described earlier in the kept history.
- **Works when:** G3 tests pass; no full description is sent twice in one kept history.

### Step 3b — Per-turn system-prompt parts (only if Step 0 shows them) [G3b]
- Move turn-matched skill prompts out of the system prompt into `TURN_CONTEXT`.
- **Works when:** `sysHash` is constant across a session in G3b.

### Step 4 — Call gate for stubs [G4]
- Every catalog tool counts as offered (`tool-gate.js`).
- Before running a stubbed tool, validate the args against the real schema (`lib/tools/schemaCheck.js`). On a mismatch, return a pointed error: "call tool_search <name> first", and do not run the tool.
- Rules that hid tools per turn (vision with an inline image, self-memory local-only, shell off) become call-time refusals with a clear message.
- **Works when:** G4 tests pass: valid stub call runs, invalid one is refused and not executed, hidden-tool rules still hold.

### Step 5 — Warm-up that matches [G5]
- `warmLlamaCppCache()` sends the session catalog and the same `chat_template_kwargs` as a real request (no forced `enable_thinking:false`), with `max_tokens: 1`.
- **Works when:** G5: the warm-up body and the first real request share `requestPrefixHash()`; live, the first real request shows `cache_n` ≥ warm-up prefix tokens.

### Step 6 — Budget fallback and switch [G6]
- If the catalog is bigger than `TOOL_SCHEMA_BUDGET_RATIO × contextWindow` (small windows), fall back to today's dynamic mode and log one line.
- Add `LLAMACPP_TOOL_CATALOG` = `stub` (default) | `dynamic`. **Touches `lib/config.js` (fragile zone): needs the developer's OK first**, then `npm run gen:env` and `npm run gen:env:check`.
- **Works when:** G6 tests pass; `gen:env:check` is green.

### Step 7 — Live verification [G7]
- Same exam as Step 0, same model, fingerprint log on.
- **Works when:** `toolsHash` never changes within the session; every request after the first reuses ≥ 90 % of its prefix (`reuseRatio()` from `lib/helpers/prefixBench.js`); total prompt-eval time drops ≥ 50 % against `baseline.md`; exam pass count is not lower than baseline. Results go to `results.md` in this folder.

## 5. Risks

| Risk | Mitigation |
|---|---|
| Grammar rejects a stripped complex schema (nested `anyOf`, arrays of objects) | G1 covers nested shapes; G7 replay of the spike cases plus one nested tool; keep any keyword that changes the accepted value set |
| Model calls a stub with guessed args, without loading | Real-schema validation in the gate (Step 4) with a pointed "call tool_search" error |
| History trim drops a tool's full description | The stub stays in the array; the model can call tool_search again; G3 checks that trimmed descriptions can be re-delivered |
| First request is bigger (whole catalog) | One-time cost, then cached; Step 5 warms it before the first message; Step 0/7 measure it; Step 6 fallback for small windows |
| Shell toggle or provider switch changes the catalog | Rare, user-driven; the memo key includes it; one expected break, logged |
| Other templates (Gemma, Ornith) place tools differently | A stable list never hurts; G2 is template-agnostic; spot-check one Gemma run in G7 |
| Hidden-tool rules weaken when every tool is listed | Call-time refusals tested in G4 |
| Cloud providers have the same tools-first cache issue | Out of scope; log to A2D as a follow-up after G7 |

## 6. Doc updates

- `id/reference/architecture.md` — tool loading in catalog mode.
- `id/reference/mcp-tools.md` — `tool_search` now returns full schemas for llama.cpp.
- `.env.example`, `docs/config-reference.md` — regenerated by `npm run gen:env` (Step 6).
- `CHANGELOG.md` — `## Unreleased` entry (ask first, per the sync-documentation skill).
- `id/reference/tech-debt.md` — delete the two 2026-12-17 Qwen4 lines once G7 passes.
