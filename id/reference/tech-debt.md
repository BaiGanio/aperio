# Known Tech Debt

What we hit and what is still broken or hanging. Suggestions go in `A2D.md`.

**Rules:** one line per entry: date, what is wrong, where. No stories: the history lives in
git and in issues. Delete an entry when it is fixed or becomes an issue or a plan. The two
tables at the end are long-lived decisions: do not "fix" them without discussion.

```markdown
## <Topic>

- <YYYY-MM-DD> <what is wrong> — <impact> (`path`)
```

## Config

- 2026-12-07 `AI_PROVIDER=deepseek` with no `DEEPSEEK_MODEL` crashed boot with a TypeError in `resolveReasoningAdapter` (`lib/workers/reasoning.js`). Re-check: the registry now has a default, but `resolveProvider` (`lib/providers/index.js:262`) reads `process.env.DEEPSEEK_MODEL` directly.
- 2026-12-08 Boolean keys are read with `=== "on"` (`APERIO_AGENT_JOBS`, `APERIO_AGENT_PLANNING`, `APERIO_SKILL_SEMANTIC`, `DOCGRAPH_AUTO_MEMORY`, `APERIO_LITE`, others), but the value check accepts `1/true/on/yes`. So `1` passes and the feature stays off. Use `isOn()` (`lib/config-sync.js`).

## Memory growth

- 2026-12-08 `ragStore` (`lib/context/ragStore.js`) keeps one embedding per trimmed pair for the life of the socket, with no cap. Since #610 every trim feeds it. Its duplicate check is a linear scan.
- 2026-12-08 `makeMemoryInterruptStore()` (`mcp/tools/files/interrupt.js`) never deletes a row; expiry only flips the status. Only the fallback path uses it.

## Storage

- 2026-12-07 `vec0` tables have no `distance_metric`, so SQLite picks KNN candidates by L2. Same order as cosine only for unit-length vectors. Fix: `distance_metric=cosine` in a lockstep migration plus `db/sqlite/vecSupport.js` and `db/sqlite/vectorMeta.js`. The `db/sqlite/store.js` header comment says cosine, which is wrong.
- 2026-12-08 `SQLITE_PATH` defaults to `./.sqlite/aperio.db` against the working folder (`db/sqlite/store.js:79`). A standalone MCP client started from another folder opens a new empty DB. Until fixed, the manual must set an absolute `SQLITE_PATH` or `cwd`.
- 2026-08-04 `splitStatements()` (`lib/db-connect/classify.js`) uses one comment grammar for all SQL dialects. No reachable effect: drivers run with multi-statement off.

## llama.cpp

- 2026-12-07 `machineCapacityPct` (`lib/providers/index.js`) and `mainPlusVlmFit` (`lib/helpers/llamacpp/vlm.js`) use the GGUF-header KV size. On gemma-4-E4B that is 10× the real figure: boot says 32% of RAM (real ~14%), and swap mode can start when both models fit.
- 2026-12-08 After a trim, the sticky tool/skill pin (`turn-planner.js`) sees only kept turns. A tool used only in a dropped turn loses the pin (#610).

## Agent loop and tool calls

- 2026-08-22 Live checks still owed: `extractPipeAngleToolCall()` (gemma) and `extractAngleToolCall()` (Ornith) in `lib/tools/executor.js`, the repeat breaker and `APERIO_TURN_MAX_TOOL_STEPS` are proven only on recorded strings and scripted loops.
- 2026-08-18 Ornith-1.0-9B-MTP repeats the same tool call until the cap stops it. Cause unknown: sampling/penalty in the llama.cpp adapter, or `ctx-size 131072`.
- 2026-08-26 `AgentSpec.filesystem`/`.memoryScopes` are never checked at tool-execution time (F-R3-04). Latent: `spawnChild`/`spawnParallel` (`lib/agent/spawn.js`) have no live caller. Report: `audit/runs/run-003/A18/report.md`.

## Document intelligence (#250)

- 2026-12-09 Open items for #250 (gemma4-E4B and Ornith model behaviour, template issuer collisions, grader ceiling): see the issue. The full run history is in git history of this file.

## Codegraph

- 2026-10-17 `extractBashFallback()` (`lib/codegraph/extract-generic.js:282`) does `source.slice(0, match.index).split("\n")` per match: quadratic. Harmless on small scripts.

## Audit program

- 2026-08-15 T7 (journeys) and T9 (closeout, deltas) of `trash/plans/aperio-continuous-audit/aperio-continuous-audit-tests.md` are not built. T1–T6 and T8 are in `audit/scripts/`.

## Dependencies

- 2026-12-09 `npm audit` shows 10 moderate advisories (incl. `uuid` via `exceljs`). The gate blocks high and critical only. Re-check when `exceljs` moves its `uuid` pin.

## Lite installer and skills

- 2026-12-08 `.github/lite/assets/uninstall.ps1` looks for the model only in `var\models`; models now live in the Hugging Face cache.
- 2026-12-08 `.github/lite/install.txt` is stale: "everything lives in the folder", a port-31337 error that no longer appears, "Settings -> Configuration".
- 2026-12-08 `skills/pdf/SKILL.md` runs `qpdf`, but `qpdf` is not in `ALLOWED_CMDS` (`mcp/tools/shell/command.js:7`).

## Tests and CI

- 2026-12-09 `(ci) install matrix` fails on `macos-latest` in the path tests (`tests/integration/routes/paths.test.js`: `/private/var/folders` paths, AP4 probe). Green on a local Mac. Runs weekly.
- 2026-12-07 `tests/e2e/real-app/real-app-ws.test.js` T45 (three overlapping chats) is flaky under full-suite load. Timing race.
- 2026-12-07 `npm test` writes into the real `var/` (`var/handoffs/` now holds 201 files, plus `sessions/`, `llamacpp/`, `roundtables/`). Sources include `tests/integration/workers/roundtable.test.js` and `tests/integration/terminal/protocol-parity.test.js`. Use a `mkdtemp` root.

## Intentional deferrals

Do not "fix" these without discussion.

| Item | Decision | Blocked on |
|------|----------|------------|
| `tree-sitter` pinned at `^0.24.7` | Cannot go to 0.25+ (ABI 15) | `tree-sitter-wasms` shipping ABI-15 grammars |
| A graph read can see one file mid-rebuild (`reindexFile()` / `reindexDocument()` in the codegraph and docgraph SQLite backends) | Accepted (S2.1, 2026-10-22). The write loops yield so indexing cannot freeze the server. Do not hold a transaction across the yields: better-sqlite3 transactions must be synchronous | Nothing |
| `run_node_script` / `run_python_script` run without a confirm click and without `APERIO_ENABLE_SHELL` | Accepted (2026-10-30), documented in `SECURITY.md`. Do not implement #456: commit `1d1b4ccb` overruled it. Skills write and run scripts to build documents | Nothing |
| `ensureLlamaCpp` adopts any llama-server on `LLAMACPP_PORT` | Kept on purpose (2026-12-07, #609): lets several tools share one server | Nothing; give each session its own port |
| A v1 `extraction` row whose connection string changed before first touch stays orphaned (`lib/db-connect/extraction.js`) | Permanent: the hash cannot be inverted. Fails closed; the error names the file | Nothing |

## Investigated and rejected

Built, measured, did not work. Do not retry the same approach without new evidence.

| Item | Finding | Evidence |
|------|---------|----------|
| Memory compaction by filler-phrase rewriting (#286) | 0.00% token savings on real memory content; it has no filler. A model paraphrase pass is too costly for short memories | CHANGELOG, #286 closing comment |
