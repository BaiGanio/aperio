# Known Tech Debt

What we hit and what is still broken or hanging. Suggestions go in `A2D.md`.

**Rules:** one line per entry: date, what is wrong, where. No stories: the history lives in
git and in issues. Delete an entry when it is fixed or becomes an issue or a plan. The two
tables at the end are long-lived decisions: do not "fix" them without discussion.

```markdown
## <Topic>

- <YYYY-MM-DD> <what is wrong> — <impact> (`path`)
```

## Storage

- 2026-12-13 Postgres docgraph `sweepMissingFiles` never deletes: `indexed_at` keeps microseconds, the JS `Date` round trip keeps milliseconds, so `IS NOT DISTINCT FROM` never matches. Deleted files stay indexed on Postgres; the mock-pool tests miss it (`lib/docgraph/backends/postgres.js`).
- 2026-12-08 `SQLITE_PATH` defaults to `./.sqlite/aperio.db` against the working folder (`db/sqlite/store.js:79`). A standalone MCP client started from another folder opens a new empty DB. Until fixed, the manual must set an absolute `SQLITE_PATH` or `cwd`.
- 2026-08-04 `splitStatements()` (`lib/db-connect/classify.js`) uses one comment grammar for all SQL dialects. No reachable effect: drivers run with multi-statement off.

## llama.cpp

- 2026-12-07 `machineCapacityPct` (`lib/providers/index.js`) and `mainPlusVlmFit` (`lib/helpers/llamacpp/vlm.js`) use the GGUF-header KV size. On gemma-4-E4B that is 10× the real figure: boot says 32% of RAM (real ~14%), and swap mode can start when both models fit.
- 2026-12-11 `inferMemories` (`lib/workers/infer.js`) runs 90 s after boot and every 30 minutes on the one llama-server slot, also when a user waits. On the Pi it blocked the chat for about 3 minutes.
- 2026-12-11 `warmLlamaCppCache` (`lib/agent/providers/llamacpp.js`) warms the prompt without the tool schemas, but a real turn sends them. On Qwen3.5-2B the warm-up cost 62 s and the next turn still read its whole ~6,200-token prompt.
- 2026-12-08 After a trim, the skill pin (`turn-planner.js`) sees only kept turns. A skill used only in a dropped turn loses the pin (#610). The tool half went away with the tool pin (#657).

## Agent loop and tool calls

- 2026-08-22 Live checks still owed: `extractPipeAngleToolCall()` (gemma) and `extractAngleToolCall()` (Ornith) in `lib/tools/executor.js`, the repeat breaker and `APERIO_TURN_MAX_TOOL_STEPS` are proven only on recorded strings and scripted loops.
- 2026-08-18 Ornith-1.0-9B-MTP repeats the same tool call until the cap stops it. Cause unknown: sampling/penalty in the llama.cpp adapter, or `ctx-size 131072`.
- 2026-08-26 `AgentSpec.filesystem`/`.memoryScopes` are never checked at tool-execution time (F-R3-04). Latent: `spawnChild`/`spawnParallel` (`lib/agent/spawn.js`) have no live caller. Report: `audit/runs/run-003/A18/report.md`.

## Codegraph

- 2026-10-17 `extractBashFallback()` (`lib/codegraph/extract-generic.js:282`) does `source.slice(0, match.index).split("\n")` per match: quadratic. Harmless on small scripts.

## Audit program

- 2026-08-15 T7 (journeys) and T9 (closeout, deltas) of `trash/plans/aperio-continuous-audit/aperio-continuous-audit-tests.md` are not built. T1–T6 and T8 are in `audit/scripts/`.

## Tests

- 2026-12-09 `npm run test:integration` still touches the real `var/` (#635 did not catch all): it makes an empty `var/scratch/mcp-<uuid>/` and writes in `var/extraction/` (`lib/db-connect/extraction.js` joins `ROOT/var`), `var/memory-compaction/` (`scripts/memory-compact-baseline.js`) and `var/benchmarks/model-tiers/8gb/uncached-exact-model/` (`tests/integration/scripts/model-tier-bench.test.js` uses `REPO_ROOT`). These paths ignore `APERIO_RUNTIME_ROOT`.

- 2026-12-14 `tests/integration/embeddings/remember-dup-eval.test.js` failed once in a full `npm test` run and passed alone. Likely timing under load with the real embedder.

## Dependencies

- 2026-12-09 `npm audit` shows 10 moderate advisories (incl. `uuid` via `exceljs`). The gate blocks high and critical only. Re-check when `exceljs` moves its `uuid` pin.

## Intentional deferrals

Do not "fix" these without discussion.

| Item | Decision | Blocked on |
|------|----------|------------|
| `tree-sitter` pinned at `^0.24.7` | Cannot go to 0.25+ (ABI 15) | `tree-sitter-wasms` shipping ABI-15 grammars |
| A graph read can see one file mid-rebuild (`reindexFile()` / `reindexDocument()` in the codegraph and docgraph SQLite backends) | Accepted (S2.1, 2026-10-22). The write loops yield so indexing cannot freeze the server. Do not hold a transaction across the yields: better-sqlite3 transactions must be synchronous | Nothing |
| `run_node_script` / `run_python_script` run without a confirm click and without `APERIO_ENABLE_SHELL` | Accepted (2026-10-30), documented in `SECURITY.md`. Do not implement #456: commit `1d1b4ccb` overruled it. Skills write and run scripts to build documents | Nothing |
| `ensureLlamaCpp` adopts any llama-server on `LLAMACPP_PORT` | Kept on purpose (2026-12-07, #609): lets several tools share one server | Nothing; give each session its own port |
| A v1 `extraction` row whose connection string changed before first touch stays orphaned (`lib/db-connect/extraction.js`) | Permanent: the hash cannot be inverted. Fails closed; the error names the file | Nothing |
| SQLite `vec0` tables have no `distance_metric`, so KNN uses L2 | Accepted (2026-12-09): `vecBuf` (`db/sqlite/mappers.js`) makes every stored and query vector unit length, so L2 order equals cosine order. Scores use `vec_distance_cosine`. Checked on a real DB: 15,796 vectors, all unit length | Nothing; a `distance_metric=cosine` migration would only matter if `vecBuf` is bypassed |

## Investigated and rejected

Built, measured, did not work. Do not retry the same approach without new evidence.

| Item | Finding | Evidence |
|------|---------|----------|
| Memory compaction by filler-phrase rewriting (#286) | 0.00% token savings on real memory content; it has no filler. A model paraphrase pass is too costly for short memories | CHANGELOG, #286 closing comment |
