# v2 → v1 back-port pack

For the v1 team (branch `master`). v1 keeps its UI. This file lists the **backend** fixes that v2 made, so v1 can port them safely.

- EPIC: #604 (label `v2-backport`). Each child issue has the full detail.
- v1 at the moment v2 started = tag `archive/v1-final` = `master` code today.
- v2 code: branch `origin/v2`. Read with `git show origin/v2:<path>`. Never merge `v2` into `master`.
- Source of every row: the "v1 study" section of each v2 spec, [`trash/plans/aperio-v2/specs`](https://github.com/BaiGanio/aperio/blob/8c2e8117eb70d7317c4fcfbf1d925cb77df58938/trash/plans/aperio-v2/specs).

## Groups
| # | Group | Risk | Pi 5 | Issue |
|---|---|---|---|---|
| 1 | FTS search: join tokens with OR and rank by bm25 | low | — | #605 |
| 2 | Store integrity: vectors, save, import | low | — | #606 |
| 3 | Memory write guards: secret check, duplicate check, useful errors | low | — | #607 |
| 4 | Prompt cache / KV reuse: keep the prefix byte-identical | medium | yes | #608 |
| 5 | llama.cpp launcher: real context, thread count, clean stop | low–medium | yes | #609 |
| 6 | Context trim: drop whole turns, with hysteresis | medium | yes | #610 |
| 7 | File gate security: open first, then prove the path | medium | — | #611 |
| 8 | WebSocket input: one schema check at the edge | medium | — | #612 |
| 9 | Config hygiene: security keys env-only, loud errors | low–medium | — | #613 |
| 10 | Tool-call JSON: no silent repair; honest token estimate | low–medium | — | #614 |
| 11 | Bounded RAM and no blocking on the request path | medium | yes | #615 |
| 12 | Tests: multi-turn runner and prefix check in CI | low | — | #616 |
| — | Pi 5 CPU/RAM bench recipe | — | yes | #617 |

Suggested order: **12** → 1 → 2 → 3 → 10 → 9 → 5 → 4 → 6 → 11 → 7 → 8. For the Pi 5: 5, 4, 6, 11 first.

## Rows per group
### 1. FTS search: join tokens with OR and rank by bm25
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.3-a | `ftsMatchQuery` joins quoted tokens with a space. In FTS5 a space is AND. A normal sentence almost never matches. | `db/sqlite/mappers.js`, `db/sqlite/search.js` | Tokens quoted and joined with ` OR `, ranked by `bm25`, title weight 4. |

### 2. Store integrity: vectors, save, import
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.3-b | Vector cleanup lives in a trigger. One delete path forgot it and left orphan vectors (L-C13). | `db/sqlite/store.js` | Delete removes the vector in code, in the same transaction. |
| S2.8-b | Content update with no new vector keeps the **old** vector. Search then finds the row by its old meaning. | `db/sqlite/store.js` | Old vector and signature cleared in the same transaction. Reindex fills it later. |
| S2.7-a | Inbox `approvePending` inserts with embedding `null`. Semantic search misses the row until a manual backfill. | `db/sqlite/store.js` | Save with vector + signature. With no embedder: save without vector; reindex fills it. |
| S2.12-a | `importAll` drops `created_at`/`updated_at`. Every imported row gets "now". | `db/sqlite/portability.js` | Import keeps the id and both dates. |
| S2.12-b | `INSERT OR IGNORE` silently skips rows that fail a CHECK. `catch {}` on wiki sources. | `db/sqlite/portability.js` | Rejected list `{id, field, why}`. Count check before commit; roll back on mismatch. |
| S2.12-c | Import never embeds. Imported rows have no vector until a later reindex. | `db/sqlite/portability.js` | Reindex runs right after the import commit. |

### 3. Memory write guards: secret check, duplicate check, useful errors
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.7-b | No secret check when saving a memory. `source` read from `process.env` in the handler. | `lib/routes/api-memories.js`, `mcp/tools/memory.js` | `hasSecret()` refuses the save. The secret is never logged. |
| S2.7-c | No duplicate check at save. Only a separate `deduplicate_memories` tool the model must remember to call. | `mcp/tools/memory.js` | Cosine ≥ 0.80 to an existing row → return the old id with `duplicate: true`. |
| S2.8-a | update/forget errors give the model no next step (L-C04). | `lib/handlers/memory/memoryHandlers.js` | `ok:false` names the field, lists allowed values, hints "call recall or list". |

### 4. Prompt cache / KV reuse: keep the prefix byte-identical
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.5-a | Retry nudges are appended to the **system prompt** (`appendNudges`). The prefix changes on every retry. | `lib/agent/providers/llamacpp.js` | Nudge goes in a trailing user message. System prompt and tools stay the same bytes. |
| S2.5-b | `fitToolsToContext()` **pops tools** when over budget. The tool prefix changes. | `lib/agent/providers/llamacpp.js` | Tools serialized once per session; sent as the same bytes every call. Trim history instead (group 6). |
| S2.6-a | Preference preload and memory pointers appended to the **system prompt** every turn. | `lib/agent/preflight.js`, `lib/agent/index.js` | Recall block goes in the **user turn**, before the user text, stored byte for byte. |
| S2.6-b | No working code recall at the tag (the Layer-2 regex is dead). The model must choose to call `recall` (L-M02). | `lib/agent/preflight.js` | Code recall every turn: semantic, top-K, signature-filtered. |
| S2.6-c | No minimum score. Semantic search returns its nearest rows even for "tell me a joke". | `db/sqlite/search.js` | `RECALL_MIN_SCORE` 50 (cosine 0.50). |
| S2.6-d | The same preload is re-sent every turn. | `lib/agent/preflight.js` | Each row injected once per session (`injectedIds`). |

### 5. llama.cpp launcher: real context, thread count, clean stop
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.5-e | Context sized from GGUF-header KV math. About 10× too high on gemma-4-E4B. | `lib/helpers/startLlamaCpp.js`, `lib/helpers/ggufModelFacts.js` | `ctx = min(LLAMACPP_SERVE_CTX, header context_length)`. No KV math. |
| S2.5-f | Two context numbers (`LLAMACPP_CTX` vs served ctx) that can disagree (L-M08). | `lib/helpers/startLlamaCpp.js` | The budget uses `n_ctx` read from `/props`. |
| S2.5-g | No thread count set. llama.cpp took 8 of 10 cores. | `lib/helpers/startLlamaCpp.js` | `-t/-tb = perfCores − EMBEDDING_THREADS`. |
| S2.5-h | Detached process + PID/`state.json` adoption. No fail-closed on a busy port. | `lib/helpers/startLlamaCpp.js` | Owned child. Port busy → `port_busy`. Stop = SIGTERM, then SIGKILL. |

### 6. Context trim: drop whole turns, with hysteresis
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.13-a | Trim cuts only **the copy sent**. The cut point moves every turn (KV loss). Stored history is unbounded. | `lib/context/trim.js` | `fitHistory()` replaces the stored history. Trim at 85 % of budget, down to 60 %. |
| S2.13-b | Message-by-message trim plus a second orphan cleanup pass (`dropOrphanedToolResults`). | `lib/context/trim.js` | Drop whole turns. No orphan tool result is possible. |
| S2.13-c | `context_trimmed` is built in 5 places. | `lib/agent/model-context-middleware.js`, `lib/agent/providers/anthropic.js`, `lib/agent/providers/deepseek.js` | One sender, in the tool loop's caller. |
| S2.13-d | Tool-result cap applied when sending. The bytes can change between calls. | `lib/context/trim.js` | Result capped once, when stored (head + tail + one mark). |

### 7. File gate security: open first, then prove the path
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.9-a | **TOCTOU:** every file handler checks the path string, then opens it later. A symlink swapped in between escapes the gate. | `lib/routes/paths.js`, `mcp/tools/files` | open → `fstat` → realpath dev+ino proof → read/write only through the handle. |
| S2.9-c | `~` means cwd in `write.js` and home in `paths.js`. | `mcp/tools/files`, `lib/routes/paths.js` | One `expandTilde` → home. |
| S2.9-d | A hard floor always allows `cwd`, so the model can write Aperio's own source. | `lib/routes/paths.js` | No floor. Empty allow-list → `E_NO_ALLOWED_DIRS` (fail closed). |
| S2.9-e | `SEED_ENV`/`BASE_DIR` read at import. | `lib/routes/paths.js` | Allow-list read from config on every call. |
| S2.9-f | The read handler opens a FIFO with no guard. The read can hang forever. | `mcp/tools/files` | `O_RDONLY|O_NONBLOCK` + `fstat`; not a regular file → `E_NOT_FILE`. |
| S2.9-g | No test for `..`, null byte, device prefixes, or a harmless name linked to a secret. | `lib/routes/paths.js` | Null byte → `E_BAD_PATH` before any fs call. Secret check on the requested **and** the real name. |
| S2.9-h | Windows path cases (#528). A win32 simulation once wrote 299 files into the repo root. | `lib/routes/paths.js` | Pure `isInside(…, path.win32)` cases: drive case, mixed separators, UNC. |

### 8. WebSocket input: one schema check at the edge
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.11-a | No schema. Ad hoc checks in 18 cases. Bad input silently ignored (`set_paths`). No `default:`, so an unknown type does nothing. | `lib/emitters/handlers/wsHandler.js` | `parseClientFrame()` once at the edge. Error codes. The socket stays open. |
| S2.11-b | The server emits event types that no list checks. | `lib/emitters/handlers/wsHandler.js` | Static test: every `emit({type})` has a `SERVER_TYPES` entry. `encodeServerFrame` throws on a bad frame. |
| S2.11-c | A raw frame or prototype keys can reach error text or objects. | `lib/emitters/handlers/wsHandler.js` | Errors never echo the raw frame. `__proto__`/`constructor` blocked. Size cap checked before `JSON.parse`. |

### 9. Config hygiene: security keys env-only, loud errors
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.2-b | The precedence switch is read from env **and** DB, plus a lite override: 3 rules for one switch. | `lib/config-resolver.js` | `APERIO_CONFIG_PRECEDENCE` is Tier-0, env only. |
| S2.2-c | `APERIO_ALLOWED_PATHS` is Tier-1, so the DB/UI can widen a security boundary. | `lib/config-resolver.js`, `lib/config.js` | Tier-0, env only. |
| S2.2-d | Module-level `_sources` Map and `EDITABLE_KEYS`/`TIER0` consts frozen at import. | `lib/config-resolver.js` | No module state. Config read through a function. |
| S2.2-e | Silent fallback on bad config values. | `lib/config-resolver.js` | `ConfigError` names the key and the layer. Secret values masked. |

### 10. Tool-call JSON: no silent repair; honest token estimate
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.5-c | `parseArgs()` regex-"repairs" bad JSON. `extractTextToolCall` turns bad JSON into `{}`. The tool then runs with empty args. | `lib/tools/executor.js` | `bad_tool_json {raw}` + `tool_args_invalid` event. The error goes back to the model. |
| S2.6-e | Tokens counted with `gpt-tokenizer`, the wrong tokenizer for gemma/Ornith. | `lib/memory/tokenCount.js`, `lib/context/trim.js` | `ceil(chars / 3)` upper bound, checked against llama.cpp `/tokenize`. |

### 11. Bounded RAM and no blocking on the request path
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.3-e | `refreshCache()` holds the whole memory table in RAM after every write. No size limit (AP6). | `db/sqlite/store.js` | No cache. Queries go to SQLite. |
| S2.9-b | Sync fs on the request path (`realpathSync`, `existsSync`, `statSync`, `readFileSync`). Each call blocks every socket (AP4). | `lib/routes/paths.js`, `mcp/tools/files` | Async fs only. A lint guard fails CI on sync fs outside boot code. |

### 12. Tests: multi-turn runner and prefix check in CI
| id | v1 problem | v1 files | v2 fix |
|---|---|---|---|
| S2.1-a | Zero multi-turn test coverage (one `runAgentLoop` per scenario). The prefix is checked only by a manual bench. | `tests/harness/run-scenario.js` | Multi-session runner. `prefixHash` asserted in CI. |
| S2.1-b | Live exam: 1 run, no seed, `durationMs` only, no holdout. | `tests/harness/run-scenario.js` | N = 5, mean + spread, max + event-loop lag, train and holdout reported apart. |

## Do not port
| Item | Why not |
|---|---|
| S2.2-a: `readConfig()` that never writes `process.env` | Touches every module (~280 env reads). Too big for a back-port. |
| S2.3-c/d: update in place with same id + `memory_history` table | Schema change and new id rules. High risk. |
| S2.3-f: vec table width from the embedder at open | Migration rework. |
| S2.4-a/b: `embedding_sig` per row | New column + reindex rewrite. |
| S2.14-a: one session object per socket | Big refactor of `wsHandler.js`. Good idea, but not a back-port. |
| D-1…D-16 (v2 design choices) | Dropped features: inbox, 9 file tools, skills matcher, router/VLM, Voyage, Postgres, encryption, wiki, self-memory, 125→20 config keys, strict WS types (**breaks the v1 UI**), one-turn-server-wide `busy`. These are v2 scope cuts, not bug fixes. |

**Known costs a port brings along (measured in v2):** inserting 10k rows with vectors 0.8 s → 1.5 s (one transaction per row); hybrid search max over 10k rows 9.2 → 10.8 ms.

## The v2 issue triage (2026-11-01) — status for v1
| # | Title | Outcome (2026-11-01) | What v2 did | Open on v1? |
|---|---|---|---|---|
| #570 | stable tool prefix | carry → close | 5 fixed tools, prefix test (S2.5 [`231a9c6b`](https://github.com/BaiGanio/aperio/commit/231a9c6b), S2.6 [`0810db84`](https://github.com/BaiGanio/aperio/commit/0810db84)) | gap still in v1 code → **group 4** |
| #569 | config gate red (unregistered env reads) | close | designed out by the S2.2 registry [`07414f3f`](https://github.com/BaiGanio/aperio/commit/07414f3f) | fix only if a v1 release needs CI green |
| #539 | terminal parity with web UI | v2-later | — | **open** |
| #532 | docgraph → memory bridge races | v2-later | — | **open** |
| #528 | Windows ARM path checks | v2-carry | win32 cases in `tests/files/is-inside.test.js` ([`abc9e78f`](https://github.com/BaiGanio/aperio/commit/abc9e78f)) | **open** → **group 7** |
| #498, #361 | planning UX | close (never) | — | closed |
| #476 | per-provider reasoning effort | v2-later | — | **open** |
| #421, #422 | i18n translation units / locale fonts | v2-later | — | **open** |
| #355–#359, #321 | multi-turn harness, prefix, contract, fixtures | carry → close | S2.1 eval [`41cbe329`](https://github.com/BaiGanio/aperio/commit/41cbe329) (plan Appendix A1) | gap still in v1 tests → **group 12** |
| #338 | Playwright browser E2E | v2-carry | Playwright tier in the new UI (S3.2) | **open** |
| #320, #319 | plan events / sub-agent spawn | close (obsolete) | — | closed |
| #250, #251 | Document Intelligence EPIC + tests | v2-later | — | **open** |
| #187 | security triage agent | close (never) | — | closed |

Closed issues keep their text on GitHub. The v2 plan holds their content: [`trash/plans/aperio-v2/aperio-v2.md`](https://github.com/BaiGanio/aperio/blob/8c2e8117eb70d7317c4fcfbf1d925cb77df58938/trash/plans/aperio-v2/aperio-v2.md) → "Appendix — carried content from closed issues".

## New lessons from v2 that apply to v1
| Lesson | What it says | Where in v1 |
|---|---|---|
| L-C26 | FTS5 implicit-AND almost never matches a sentence. OR + bm25 finds 22/24. | `db/sqlite/mappers.js` → group 1 |
| L-C31 | A config layer with nothing feeding it passes every unit test. Test the boot path end to end. | `lib/config-sync.js` → group 9 |
| L-M02 | Code must do the recall. Tools only: 6–8/15. Code recall: 15/15. | group 4 |
| L-M21 | GGUF-header KV math is ~10× too high for gemma-4-E4B. Size from the served `n_ctx`. | group 5 |
| L-M22 | A hybrid model (Ornith) loses all KV reuse on any prefix change: 0.4 %, 8.2 s vs 0.35 s per turn. | group 4 |
| L-M23 | A recall threshold tuned on corpus questions is too strict for chat (0.62 → 0.50). | group 4 |

Full list: [`trash/plans/aperio-v2/lessons-ledger.md`](https://github.com/BaiGanio/aperio/blob/8c2e8117eb70d7317c4fcfbf1d925cb77df58938/trash/plans/aperio-v2/lessons-ledger.md).

**How to port (same for every group)**
1. Read the v2 code and test with `git show origin/v2:<path>`. Do not merge `v2` into `master`.
2. Copy the v2 test first and cut it to v1 shapes. Keep its edge cases. Run it: it must be **red** on v1.
3. Make the fix in the v1 file. Run it: **green**. Run the full v1 suite.
4. One group = one PR. The v1 UI does not change.
