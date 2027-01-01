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

- 2026-08-04 `splitStatements()` (`lib/db-connect/classify.js`) uses one comment grammar for all SQL dialects. No reachable effect: drivers run with multi-statement off.

- 2026-12-30 The terminal (`lib/terminal/runtime.js`) still compares env values with the last boot. If the server gets values from Docker or k8s and the terminal uses the same database without them, the next server start can drop those saved Settings. MCP hosts and scripts no longer do this.

- 2026-12-31 A Postgres database made before the migrations were renamed (it has `001_init.sql` in `schema_migrations`, July 2026 or older) cannot start: `001_core.sql` fails with "relation memories already exists" (`db/migrate.js`). Same on Postgres 16 and 17. The local `aperio_data` volume is one.

- 2027-01-01 With `APERIO_DB_ENCRYPT` on, an MCP host that starts `mcp/index.js` without the server never saves the encrypted file: the process ends without `store.close()`. New data stays as plain text in the temp folder until the next start restores it. If the temp folder is emptied first, that data is lost (`mcp/index.js`). Found by reading.

- 2027-01-01 A change of the embedding provider makes new vectors for every indexed folder, also for a folder that is no longer allowed. With Voyage, its stored text goes to the cloud (`lib/embeddings/reindex.js`). Found by reading.
- 2027-01-01 Remove an indexed folder, restart, then add it back: its index shows again, but no watcher starts until the next restart, and "Index" says "already indexed" (`queueTarget` in `lib/services/folder-indexing.js`). Without a restart in between it works. Found by reading.

- 2027-01-01 On SQLite, the vector part of the code and document search takes the nearest 60 rows first and filters by folder, kind or type after that. Rows of other or removed folders can push good matches out; the text search still finds them (`search` in `lib/codegraph/backends/sqlite.js` and `lib/docgraph/backends/sqlite.js`). Memory recall is fixed (F-R4-A13-1). Found by reading.
- 2027-01-01 On a big Postgres database, recall can use the HNSW index, which also filters after the search, so old versions of memories may push live ones out (`db/postgres/search.js`). Not seen with 70 old versions on Postgres 17. Found by reading.

- 2027-01-01 The reindex driver and the start-up backfill read a text, make its vector, and write it without a check that the text is still the same. A self-memory or wiki article that is edited in that moment can keep the vector of its old text (`lib/embeddings/reindex.js`, `lib/helpers/embeddings.js`). The retry queue is fixed (F-R4-A13-3). Found by reading.

- 2027-01-01 The next time of a background job comes from its last saved run. If the run history is deleted, or `AGENT_RUN_RETENTION_DAYS` is shorter than the interval, the job runs again soon after a restart (`lib/workers/interval-clock.js`).

- 2027-01-01 Two Aperio servers on one database both run each background job, and the start of one marks the running jobs of the other as "interrupted" until they end (`interruptAgentRuns`, `lib/workers/agent-scheduler.js`). A claim in the database is missing. Found by reading.
- 2027-01-01 When a background job is deleted, its run history and the saved tool results of its runs stay. The page no longer shows them, so only `AGENT_RUN_RETENTION_DAYS` can remove them, and it is off by default (`deleteAgentJob` in `db/*/agentJobs.js`). Found by reading.
- 2027-01-01 Saved tool results of job runs from before migration 016 have no owner in the database. Delete of such a run leaves its files in `var/agent-artifacts/runs`; only `AGENT_RUN_RETENTION_DAYS` removes them.
- 2027-01-01 The contract tests need a fresh Postgres for each run: `seed-corrections.test.js` deletes a seed note, so a second run on the same database fails (`tests/integration/db/contract/`).

## Cleanup

- 2027-01-01 `pidsOnPort()` and `killPids()` in `lib/utils/chat-utils.js` have no caller, only tests, and do not work: `execSync` takes no argument list. `lib/helpers/ensurePort.js` has the working versions.

## Background jobs

- 2027-01-01 When a job is saved or deleted while a watcher job waits to run, the changed files that it waits with are lost: `reload()` makes new lists (`wireWatcherJobs` in `lib/workers/agent-scheduler.js`). Found by reading.
- 2027-01-01 GitHub triage: an issue that is closed leaves the list only through the webhook, or when a read gets all open issues without a filter. With more than 1,000 open issues and no webhook, it stays (`closeMissingIssues` in `mcp/tools/github.js`).

## Settings

- 2027-01-01 The skill editor looks broken in the light theme: the window is see-through and dark, the fields touch the left and right edge, and at 1280×720 the Save button is out of view (`public/scripts/skills-panel.js`, `.fpm-dialog` and `.fpm-body`). Seen in a browser test picture; older than #662.
- 2027-01-01 The Config page shows `DATABASE_URL` in full, and that text can hold the database password: its type is `text`, not `secret` (`lib/config.js`). `aperio_settings` does not show it. Found by reading, not tried.

## Agent loop and tool calls

- 2027-01-01 With the Codex provider, a setting card that comes from a file or a page has no warning: Codex runs its own MCP process, so `lib/agent/tool-safety-middleware.js` does not see its calls. Nothing changes without a click of the user. Found by reading, not tried.
- 2027-01-01 `gemma-4-E4B` did not make a setting card for "Make the text 120%.": it called no tool and said that it cannot change the display (1 live try, `npm run settings:bench -- orders`). The other 9 orders worked.
- 2027-01-01 A message such as "Read <link> and summarize it in two sentences." starts the summary of the chat (`isSummarizeIntent()` in `lib/emitters/handlers/ws/helpers.js`), not a normal turn. In a new chat the user gets an empty answer. Seen live two times.
- 2027-01-01 The terminal chat without a server does not stop the llama.cpp engine when it closes: `lib/terminal/standalone.js` starts it, but nothing there calls `stopLlamaCpp()`. Seen live: an engine with no parent process kept about 22 GB for Qwen4-35B.
- 2026-12-30 A person cannot approve an action that a background job asks for: the Agents panel shows it, but has no approve button, and a file request expires after 2 minutes (`public/scripts/agents-panel.js`, `lib/routes/api-interrupts.js`).
- 2026-12-31 Image questions get a long description, also when the user asks for one word: Gemma-4-E4B did this in 2 of 3 live tries. Likely cause: the "be thorough and detailed" text in `imageHintParts()` (`lib/agent/index.js`).
- 2026-12-31 An image counts as 1024 tokens for every local model (`lib/helpers/imageTokens.js`), but some models, such as Gemma, may need only about 256. Old messages are then cut too early. Better: one value per model.
- 2026-12-31 Live check still owed: a memory that a trim removed comes back (F-R4-A07-1, `recallAgain` in `lib/agent/index.js`). The live llama.cpp run had embeddings off, so only the mock test covers it.
- 2026-12-31 Live check still owed on a cloud provider for the #723 context changes (F-R4-A07-1 to A07-4). Skipped because it costs money.
- 2026-12-31 Live check still owed for F-R4-A06-8 (Claude refusal) and F-R4-A06-9 (Gemini stop), #723. Only fake streams were used. Skipped because it costs money.
- 2026-12-31 In a round-table, a `provider` event from Agent B (thinking found, or a new llama.cpp context size) can change the model name, the selected model and the context size on the page to those of Agent B: the handler in `public/scripts/streaming/events/lifecycle.js` does not look at `agent_id`. Found by reading, not tried.
- 2026-12-31 Aperio asks llama-server for the memory of a model (`lib/helpers/llamacpp/measure.js`). If the engine gives no answer, the old math is used, and it misses up to about 2 GB: work buffers (0.2 to 1.7 GB) and the picture file (0.3 to 1.1 GB), with only 1 GB added for both. A model that is not downloaded yet also uses the old math.
- 2026-12-31 The memory question takes 1 to 3 seconds, but 5 of about 60 runs took 8 to 10 seconds (gemma-4 and BgGPT, not the same model each time). Cause not found. It happens at most once for each model and setting, because the answer is saved.
- 2026-12-31 Aperio copies one rule of llama.cpp: `--lazy-mode auto` keeps tables over 4 GiB on disk (`LAZY_TABLE_MIN_BYTES` in `lib/helpers/ggufModelFacts.js`, row A3 of #660). It was correct in build 13368. When llama.cpp changes the rule, Aperio counts wrong. Check: `diskBackedGB` > 0 but no `lazy read enabled` line in the engine log.
- 2026-12-31 A new or resumed chat in the same tab keeps the tools that the old chat loaded: `createLoadedToolRegistry()` (`lib/agent/loaded-tools.js`) goes by the message list, and `startNewChat()` empties that list but does not replace it. Found by reading, not tried. Effect: more tool schemas in the prompt than needed.
- 2026-12-30 No test covers Stop during `run_shell` (`collectPipeline()` in `mcp/tools/shell.js`), and Stop during a real `office_convert` was never tried. Scripts are tested.
- 2026-12-30 No test covers discuss mode after a model switch in the terminal client: a `provider` event without `roundtableAvailable` must leave discuss mode as it is (`lib/terminal/proxy.js`).
- 2026-12-30 When the model was changed in another tab and this tab waits for "new chat or keep", a message sent before the choice is refused with an error and is lost: the user must type it again (`waitsForChoice()` in `lib/emitters/handlers/wsHandler.js`).
- 2026-12-30 Stop does not end the short summary that Discuss makes: `handleDiscussStart()` (`lib/emitters/handlers/ws/summarize.js`) runs outside the turn lock and passes no abort hooks to `askModel()`. A failed summary is not used.
- 2026-12-30 In a round-table with a local and a cloud agent, the local agent can recall private memories, and its answer goes to the cloud agent as text (`runRoundTable` in `lib/workers/roundtable.js`). Redact mode covers cloud agents only.
- 2026-12-28 The sandbox report repeats old blocks when the same command runs again: `sandbox-runtime` keeps violations by command text. The model can see a "no" that is not true any more (`sandboxReport` in `mcp/tools/shell/sandbox.js`).
- 2026-12-30 `saveWorkflowMemory()` (`lib/agent/workflow-detection.js`) and `handleSaveSuggestions()` (`lib/emitters/handlers/ws/suggestions.js`) report "saved" also when `remember` fails: `callTool` returns the error as text and does not throw. `rememberSummary()` checks it (#720); let all three share that check.
- 2026-12-28 The tool handlers still have their old "run with a confirm token" branch, but `mcp/tool-approvals.js` refuses such calls first. Only tests use the branch. Remove it and move the tests to the `decide*` functions (`mcp/tools/files/`, `mcp/tools/github.js`, `mcp/tools/extraction.js`, `lib/handlers/database/databaseHandlers.js`).
- 2026-08-22 Live checks still owed: `extractPipeAngleToolCall()` (gemma) and `extractAngleToolCall()` (Ornith) in `lib/tools/executor.js`, the repeat breaker and `APERIO_TURN_MAX_TOOL_STEPS` are proven only on recorded strings and scripted loops.
- 2026-08-18 Ornith-1.0-9B-MTP repeats the same tool call until the cap stops it. Cause unknown: sampling/penalty in the llama.cpp adapter, or `ctx-size 131072`.

## Codegraph

- 2026-10-17 `extractBashFallback()` (`lib/codegraph/extract-generic.js:282`) does `source.slice(0, match.index).split("\n")` per match: quadratic. Harmless on small scripts.

## Audit program

- 2026-08-15 T7 (journeys) and T9 (closeout, deltas) of `trash/plans/aperio-continuous-audit/aperio-continuous-audit-tests.md` are not built. T1–T6 and T8 are in `audit/scripts/`.

## Windows

- 2027-01-01 The Word extras (`lib/helpers/capabilities.js`) look for and start `python3`. The normal Python for Windows is often only `python`, so the check can say "missing" and the install can fail. Found by reading, not tried.

## Tests

- 2026-12-14 `tests/system/remember-dup-eval.test.js` failed once in a full `npm test` run and passed alone. Likely timing under load with the real embedder.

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
| Memory compaction by filler-phrase rewriting (#286) | 0.00% token savings on real memory content; it has no filler. A model paraphrase pass is too costly for short memories | `docs/changelog/2026.md`, #286 closing comment |
