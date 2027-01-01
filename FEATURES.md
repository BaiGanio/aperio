# Aperio — Feature Inventory

Single source of truth for **what exists**. If you add or remove a feature, change it here in the same PR — otherwise it didn't ship.

Last reconciled: 2026-07-17 · Version: 0.67.4

---

## Memory
- Save memories with type (`fact`, `preference`, `project`, `decision`, `solution`, `source`, `person`, `inference`, `workflow`), title, tags, importance, optional `tier` (1=normal, 2=sensitive, 3=private), optional expiry (`remember`)
- Semantic + full-text recall across all memories (`recall`) — accepts `maxTier` to filter by sensitivity and `min_score` (0–1, semantic mode) to leave out weak matches
- Code recall — before each turn, code searches memory with the user's words and adds the best matches (top 5, cosine ≥ 0.50, ≤ 800 tokens) to the user turn as a preview; each memory once per conversation; the model keeps the `recall` tool (`APERIO_AUTO_RECALL`, `APERIO_RECALL_TOP_K`, `APERIO_RECALL_MIN_SCORE`, `APERIO_RECALL_TOKEN_BUDGET`; `lib/agent/user-turn.js`)
- Update by ID — tombstones old version, regenerates embedding (`update_memory`)
- Delete by ID (`forget`)
- Generate embeddings for memories missing one (`backfill_embeddings`)
- Find and merge near-duplicates by cosine similarity (`deduplicate_memories`)
- **Workflow detection**: after a turn with 2+ successful meaningful action calls, emits a `workflow_suggestion` event prompting the model/user to save the sequence as a `workflow` memory; background reads, recall, and searches are excluded from the trigger. In the terminal, `/save-workflow <name>` saves every step of that turn (file names, not full paths) plus the user's request as a `workflow` memory directly, with no model involved (`save_workflow` WS message for the server-connected terminal). In the web UI, a card under the answer does the same: change the name and press Save
- **Workflow replay**: before each turn, the best-matching saved `workflow` memory (one row, `APERIO_RECALL_MIN_SCORE`, off with `APERIO_AUTO_RECALL=off`) goes into the user turn, never the system prompt, so the prompt cache stays valid. Aperio reads the tool names from the saved steps and compares them with the real tool calls; when the first two match, it sends `plan_created` with `workflowId` and `workflow_replay`, and tracks drift as usual. A workflow in free text still asks the model for a written plan, also with `APERIO_AGENT_PLANNING` off. The terminal prints the steps; the web UI shows a card whose steps fill in (`lib/agent/workflow-replay.js`, `public/scripts/streaming/events/workflow.js`)
- **Scope preferences**: preferences tagged `scope:<term>` (e.g. `scope:auth`) inject a system-prompt hint and safely scope `grep_files` from either the original user query or the eventual search pattern

## Self-Memory
- Agent's own walled-off memory store — separate table, never mixed with user memories
- Save notes with title, tags, importance, language, confidence (`self_remember`) — model identity recorded in `generated_by`
- Semantic + full-text recall across own notes (`self_recall`)
- Revise in-place by ID (`self_update`)
- Delete by ID (`self_forget`)
- Local-only: never surfaced on cloud providers

## Wiki
- Create/update LLM-authored, cited articles; upsert by slug, bump revision (`wiki_write`)
- Hybrid full-text + semantic search (`wiki_search`)
- Browse newest-first by tag / status / updated-since (`wiki_list`)
- Fetch full article by slug with breadcrumb + optional stale-refresh (`wiki_get`)

## Code Graph
- Conversational indexing: ask the main chat agent to index an authorized repository or folder; indexing starts asynchronously and progress remains visible in the Code Graph panel (`index_folder`)
- tree-sitter symbol/call/import/`extends` extraction — JS/TS/JSX/TSX (+ extended langs)
- One-shot index of a directory (`node lib/codegraph/indexer.js .`)
- Live reindex on save via chokidar watcher (`APERIO_CODEGRAPH=on`)
- Hybrid FTS + semantic symbol search (`code_search`)
- File symbol outline by line (`code_outline`)
- Source slice for a qualified symbol with doc + padding (`code_context`)
- Reverse call graph — who calls this (`code_callers`)
- Forward call graph — what does this call (`code_callees`)
- List indexed repos with file/symbol counts + last-indexed (`code_repos`)
- Relation-agnostic neighborhood traversal — calls/imports/`extends`/references, in/out/both, depth 1–3, honest truncation (`code_neighbors`)
- Bounded shortest path between two symbols — directed or undirected, with a distinct disconnected result (`code_path`)
- Architecture insights — communities, hotspots, cross-community bridges, and import cycles (`code_insights`)
- Confidence-aware edges — `EXTRACTED` (direct syntax) vs `INFERRED` (name/import resolution), with provenance; no fabricated destinations
- Synthetic per-file nodes with persisted import edges and file-level import-cycle detection
- Deterministic community detection (seeded Louvain), computed lazily per graph revision and cached
- Bounded UI graph payload for visualization (`GET /api/codegraph/graph`)
- Multi-repo support, honors the allowed-folders list (`APERIO_ALLOWED_PATHS`)
- Backends: Postgres and SQLite

## Doc Graph
- Conversational indexing: ask the main chat agent to index an authorized document folder; indexing starts asynchronously and progress remains visible in the Document Graph panel (`index_folder`)
- Extract + chunk documents — MD, TXT, HTML, PDF, DOCX, XLSX, PPTX, EML
- One-shot index of a directory (`node lib/docgraph/indexer.js .`)
- Live reindex on save via chokidar watcher (`APERIO_DOCGRAPH=on`)
- Hybrid FTS + semantic chunk search (`doc_search`)
- Auto-memory bridge (`DOCGRAPH_AUTO_MEMORY=on`): extracts terminal facts (amounts,
  dates) from doc_batch reads and promotes compact privacy-safe memories for
  trend-question recall — tier 2 (sensitive), namespaced opaque dedup tags,
  multi-record guards
- Document outline by section/heading (`doc_outline`)
- Chunk slice for a document with surrounding context (`doc_context`)
- Cross-document reference extraction — links/citations (`doc_refs`)
- List indexed doc repos with counts + last-indexed (`doc_repos`)
- Backends: Postgres and SQLite

## Extraction Templates
- Learns a document's shape once, confirmed, and recognizes/reuses it on later documents instead of re-deriving field labels and a `CREATE TABLE` from scratch every time — a document matching no learned template still falls through to the ad-hoc extraction flow unchanged
- Rank a document's text against every known template by Unicode-aware whole-word keyword overlap; reports `confident` / `ambiguous` / `none`, never silently guessing between two close-scoring templates (`extraction_template_match`)
- Propose a new template from a document's own labeled amount/date evidence — confirm-before-save, same two-phase gate as `db_execute`; nothing persists until the user confirms (`extraction_template_propose`)
- Extract fields against a matched or named template: regex/label-first, then one targeted LLM lookup for anything still unresolved — never a full re-extraction, and a field is only ever reported missing if both steps found nothing (`extraction_apply`)
- Duplicate-source prevention: a source is only ever recorded as extracted after its `db_execute` write is independently verified server-side (the confirmed statement really was an INSERT, and the source hash appears in its own bound parameters) — a re-read of the same document reports "already extracted" instead of silently re-running (`extraction_log_check`, `extraction_log_record`)
- List/get/delete learned templates (`extraction_template_list`, `extraction_template_get`, `extraction_template_delete`)
- Backends: Postgres and SQLite

## Databases
- Generic SQL client over named connections — the user's own SQLite / Postgres / MySQL / SQL Server databases **and** Aperio's internal store (the built-in `aperio` connection, read-only)
- List connections without leaking secrets (`db_connections`)
- Introspect tables, columns, indexes, foreign keys (`db_schema`)
- Read path — one read statement, server-side row cap (`db_query`); rejects writes/DDL and multi-statement batches
- Write/DDL path — two-phase confirm-before-write (`db_execute`); rejects reads, multi-statement batches, and read-only connections
- Statement classifier strips comments, rejects multi-statement batches, and escalates data-modifying CTEs/`EXPLAIN ANALYZE` off the free read path
- Bound-parameter validation before a write is ever proposed — the SQL's placeholders are counted with each engine's real rules (mysql2's `?`/`??` and its executable-comment forms, Postgres `$N` and dollar-quoting, SQL Server `@pN`, SQLite's anonymous/numbered/named mix including index gaps and aliases), so a `params` array that wouldn't actually bind is rejected with a clear message instead of failing at execution after the user confirms
- Read-only by default; reads enforced at the connection level (read-only handle / READ ONLY transaction) as defense in depth; parameters always bound, never interpolated
- Connections configured in **Settings → Database connections** (or `DB_CONNECTIONS` headless seed); passwords field-encrypted at rest (`var/db-connect.key`) and never returned to the browser
- Engines: SQLite, Postgres, MySQL (`mysql2`) and SQL Server (`mssql`) all bundled; the MySQL/SQL Server drivers still import lazily so they only load when used. SQL Server read-only is enforced at the tool level (its row cap uses result streaming, not a TOP/subquery wrapper)

## Files & Documents
- Read text/code file, paginated, 500 lines/call (`read_file`)
- Create/overwrite, write-path guarded (`write_file`)
- Append without touching rest (`append_file`)
- Exact-string replace, `replace_all` option (`edit_file`)
- Two-phase token-confirmed delete (`delete_file`)
- Traverse a project folder — tree + key files (`scan_project`)
- Recursively search allowed code/text files with literal, line-numbered matches (`grep_files`); skips secrets, symlinks, dependencies, build output, and files over 500 KB
- Generate multi-sheet `.xlsx` in the owning session scratch workspace, with an exact verified path and download card (`generate_xlsx`)
- Generate `.docx` in the owning session scratch workspace via Node `docx` lib (`generate_docx`); read `.docx` text (`read_docx`)
- Attachment handlers: PDF, DOCX, PPTX, text, image; persisted images and scanned PDFs live under `var/scratch/<session-id>/attachments/`
- PPTX generation via script + `run_node_script` (see `skills/pptx/`)
- Advanced DOCX edit (tracked changes, comments, validation) via opt-in Python toolchain + `run_python_script` (see `skills/docx/`)
- Generated HTML artifacts open in a large sandboxed Preview/Code modal, with direct Open in browser, Show in folder, and Copy actions; host-folder reveal is restricted to regular files inside `var/scratch/`
- Generated XLSX artifacts open in a bounded spreadsheet modal with sheet tabs, formulas, header styling, and horizontal/vertical scrolling for large tables
- Artifacts the model emits inline (rather than writing via a tool) are persisted to the session workspace and get the same actions, plus a live build card showing a spinner and byte count while the file streams in
- Standalone MCP generation uses isolated `var/scratch/mcp-<run-id>/` workspaces that age out with `SESSION_RETENTION_DAYS`; `/uploads` is retained only as a read-only compatibility mount for older cards

## Shell
- Run a `.js` script in an allowed write path (`run_node_script`)
- Run a `.py` script in an allowed write path, requires host `python3` (`run_python_script`)
- JS syntax check without executing (`syntax_check`)
- Run an allowlisted shell command in a write path (`run_shell`) — on by default where the OS sandbox works (`APERIO_ENABLE_SHELL=auto`)
- OS sandbox for all three on macOS and Linux (`APERIO_SANDBOX=auto`): only the allowed folders, no secret files, no git hooks, only the sites in `APERIO_SANDBOX_ALLOWED_DOMAINS`; scripts get no API keys or tokens
- Ask cards at the edge: a blocked file (macOS) offers Allow once / Add folder / No; a site that is not allowed offers Allow once / Always allow / No while the script waits
- Ask before each script where there is no sandbox (Windows, containers): "Run this script?"
- LibreOffice jobs through one fixed tool (`office_convert`: `to_pdf`, `recalc`, `accept_changes`)
- Settings → Extras shows the script sandbox status; the Linux lite installer offers to install `bubblewrap`, `socat` and `ripgrep`

## Web & Image
- Fetch URL, strip HTML, with offset paging for long pages (`fetch_url`)
- Web search returning title, URL and snippet (`web_search`) — Tavily API when `TAVILY_API_KEY` is set, else DuckDuckGo with no key; a DuckDuckGo bot-check block is reported, not shown as "no results"
- Load image from path or base64 for analysis (`read_image`)
- Normalize image to RGB PNG, letterbox 896×896 (`preprocess_image`)
- Describe image (`describe_image`) with the model `VISION_PROVIDER` picks: `local` uses the llama.cpp vision model — whichever model measurably has vision (a cached mmproj file wins), always gemma-4-E4B when the main model doesn't; `cloud` uses any OpenAI-compatible API (`VISION_BASE_URL`, `VISION_API_KEY`, `VISION_MODEL`); `off` answers at once that no model reads images

## GitHub
- Fetch an issue with body + comments (`fetch_github_issue`)
- List the open-issue backlog for triage (`list_github_issues`) — resolves the repo(s) from an explicit `repo`, a `project` name, or the user's `triage.repos` setting (never a hardcoded default); filters out PRs; records each issue in the triage ledger
- Record a triage verdict in the local ledger (`record_issue_triage`) — server-side dedup so the daily job never re-reads an issue
- Open a new issue (`create_github_issue`)
- Update / close an existing issue (`update_github_issue`)
- Daily issue-triage background job (`issue-triage`) + on-demand planner (`issue-planner`), both seeded **disabled** and repo-less; real-time capture via the GitHub webhook (`POST /api/github/webhook`, HMAC-verified with `GITHUB_WEBHOOK_SECRET`); a closed issue leaves the list. Triage is read-only (no token for public repos) and treats issue text as untrusted data

> **77 MCP tools total**, callable by any MCP client (Cursor, Windsurf, Claude, etc.).

## Agent & Reasoning
- Agent loop with tool-calling (`lib/agent/index.js`)
- Validated `AgentSpec` contract — normalizes provider/model overrides, identity/persona, character, skills, memory scopes, tool allowlists, filesystem rules, interrupt policy, timeout, recursion depth, concurrency, and optional output JSON Schema while rejecting unknown security-sensitive fields; `createAgent` consumes specs through a legacy-compatible adapter and filters provider-visible tool schemas by explicit allowlist (`lib/agent/spec.js`, `lib/agent/index.js`)
- Portable agent bundles — optional `createAgent({ bundleDir })` directories can provide `AGENT.md`, `permissions.json`, `memory-scopes.json`, `output.schema.json`, and agent-local `skills/`; bundle policy is normalized into `AgentSpec` and cannot widen explicit administrator tool, filesystem, memory, interrupt, recursion, concurrency, or timeout limits (`lib/agent/bundle.js`)
- Provider-neutral lifecycle middleware contract — seven ordered async hooks with immutable request snapshots, explicit returned updates/short-circuiting, validated named registrations, and failure attribution (`lib/agent/middleware.js`)
- Tool safety middleware — failure-budget gating, repeated-call detection, untrusted-content fencing, taint propagation, and tainted-write confirmation now run as named `beforeTool`/`afterTool` adapters while preserving existing WebSocket events and limits (`lib/agent/tool-safety-middleware.js`)
- Model-context middleware — the native Anthropic/llama.cpp/Gemini/DeepSeek loops share named context-trimming, memory-pointer, skill-injection, tool-profile, and result-offload adapters while retaining provider-local wire serialization and redaction (`lib/agent/model-context-middleware.js`)
- Whole-turn context budget with automatic compact (#610, #717, #718, #719) — before each model call the chat is checked against the context window. At 85 % the oldest whole turns (a user message and all that follows it) leave the window, down to 60 %. The model writes a summary of them, and the summary stays in the chat; if the summary fails, the turns are only cut and the chat goes on. Below 85 % nothing changes, so the llama.cpp KV cache stays valid. The turns that left are saved to the session file at once and stay findable: each new message looks them up and adds the matches as "Relevant earlier context", also after a reconnect, a resume or a branch, and in the standalone terminal. The web page and the terminal show the same text when a compact starts (`context_compacting`) and ends (`context_compacted`), and the header meter goes down after it. A tool result never loses its call, a big tool result is cut to head + tail once (the first time it is sent), and a user message too big for the window ends the turn with a `context_full` error. No handoff starts by itself: `/handoff` writes a document and leaves the chat as it is. When the user asks for a summary, Aperio saves it to memory only after a yes; an automatic compact never saves to memory (#720). The Claude Code and Codex providers manage their own context (`lib/context/trim.js`, `lib/context/compact.js`, `lib/context/ragStore.js`, `lib/agent/turn-budget.js`; `CONTEXT_TRIM_AT_PCT`, `CONTEXT_TRIM_TO_PCT`, `CONTEXT_OUTPUT_RESERVE`, `CONTEXT_TOOL_RESULT_PCT`, `CONTEXT_RAG_MAX_PAIRS`)
- Bounded lifecycle diagnostics — each native run retains up to 200 metadata-only hook records (identity, timing, decision, error class) with read-only last-run inspection; prompts, arguments, results, error messages, secrets, and artifact contents have no trace storage path (`lib/agent/lifecycle-trace.js`)
- Durable interrupt service — pending sensitive-action descriptors persist in SQLite/Postgres with canonical arguments or protected payload references, digests, allowed decisions, expiry, decision/claim/completion state, and atomic claim-before-execute semantics; approve/edit/reject/respond decisions are supported and same-decision replays are idempotent while conflicting replays are rejected (`lib/security/interruptService.js`). File write/delete approvals and `db_execute` database-write confirmations now use this service; `/api/interrupts` and the chat UI list pending actions after reconnect and let the user approve, safely edit JSON arguments, reject, or respond without execution.
- Lossless large-result offloading — oversized text tool results are secret-redacted and stored immutably under a private session/run scope; the model receives a bounded head/tail preview with an artifact ID instead of losing the full result to context trimming (`APERIO_TOOL_RESULT_OFFLOAD_TOKENS`, `APERIO_TOOL_RESULT_OFFLOAD_BYTES`)
- Chunked result recovery — after an offload in the active run, the read-only `read_artifact` tool pages the complete result by byte offset/limit under code-enforced session/run ownership (8,192-byte default chunk, 24,000-byte maximum chunk, 32,000-byte maximum response)
- Artifact lifecycle and observability — session artifacts are deleted/pruned with sessions; run artifacts follow `AGENT_RUN_RETENTION_DAYS`; logs and background-run history expose only offload IDs/scopes/counts/byte totals, never stored content
- Structured tool-result envelope (agent-harness-epic WS3) — `summarizeResult()` produces one documented shape, `{ok, summary, detail?, artifact?: {id, tokenCount, byteCount}}`, for the `tool_result` WebSocket event; an offloaded result's artifact pointer is folded into this envelope (computed after provenance fencing, same ordering as before) instead of only reaching the UI via a separate event or the model-facing preview text, and the raw pre-redaction `detail`/`details`/`memories` fields are dropped from the event whenever an artifact is present so an oversized result's un-redacted content never reaches the socket (`lib/agent/toolActivity.js`, `lib/agent/tool-hooks.js`)
- First-class providers: llama.cpp (vendored, self-managed), Anthropic, DeepSeek, Gemini, Claude Code Agent SDK, and OpenAI Codex CLI
- MTP drafting for local models (#701) — when a cached model ships a multi-token prediction head or drafter, llama.cpp uses it automatically: 37–47% faster on code in our test on three models, about the same on normal text. Skipped on a llama-server too old to know it; `LLAMACPP_MTP=off` turns it off (`lib/helpers/llamacpp/mtp.js`)
- Codex provider: authenticated `codex exec --json`, Aperio MCP tool access, explicit sandbox/approval policy, session-scoped persisted thread resume, background completions, setup wizard, and round-table support
- Tool-activity card parity for Codex and Claude Code — both providers previously ran tool calls invisibly to the user (Codex's shell/MCP items ran in a subprocess bypassing the tool hook entirely; Claude Code's SDK built-in tools like Bash/WebFetch had no card at all). Codex now synthesizes `tool_start`/`tool_result` cards from `item.started`/`item.completed` events (canonical tool name, real command/args, honest ok/timing — never a fabricated checkmark for a status the subprocess didn't report); Claude Code synthesizes cards for SDK built-in tools from `assistant`/`user` message tool_use/tool_result blocks, deduplicated against the Aperio MCP tools that already get a card via the shared tool hook (both loops share the same per-turn card sequence to avoid seq collisions). Cards left pending by an abort, crash, or dropped event resolve as failed rather than staying stuck "running".
- Native image and skill support for Codex and Claude Code — both providers previously silently dropped any attached image and never received Aperio's skills. Codex now decodes image content blocks to temp files under the session scratch dir and passes them via the CLI's real `-i/--image <FILE>...` flag (cleaned up after the turn); Claude Code now sends its prompt through the Agent SDK's `AsyncIterable<SDKUserMessage>` form carrying the same Anthropic-shaped image blocks Aperio already builds. Both providers also now get Aperio's own skills each turn (a new `ctx.getSkillsBlock`: the skill list, plus always-on and `/skill` skills) instead of pointing native `.codex/skills/`/`.claude/skills/` discovery at Aperio's `skills/` directory — which would have bypassed the skill panel's enable/disable state and the forced `/skill` command — so the `skills_matched` chip now fires for these providers too. Fixed alongside: Claude Code's `runClaudeCodeLoop` was silently discarding its entire `opts` parameter, so no `extraSystem` content (memory pointers, post-compression RAG context, workspace directives) ever reached a Claude Code turn; it now reaches the model via the SDK's `systemPrompt.append` channel, concatenated with the skill content. `providerDropsImages()`/the image-drop notice machinery stays in place (now empty) for a future text-only provider.
- Tools and skills loaded on demand (#657) — every turn offers the same core tools (memory, file read/search/write/edit, the two settings tools, `run_shell` when enabled, `tool_search`, `load_skill`); other tools are listed by name and loaded with `tool_search`, skills are listed by name and loaded with `load_skill` as a tool result; loaded tools stay for the conversation in one fixed order, and a call to a tool not offered in the turn is refused (`lib/agent/tool-gate.js`). On llama.cpp a loaded tool appears inside the chat, not at the top: Aperio patches the model's chat template at start-up (Qwen4, Qwen3.5/Ornith, Gemma 4), so loading a tool never makes the model re-read the whole prompt
- Frontend design guidance (`skills/frontend-design/`) for polished, responsive, accessible web interfaces and self-contained HTML artifacts; HTML-file requests activate it automatically
- Reasoning / thinking mode with reasoning-chain replay, at parity across all providers — llama.cpp/DeepSeek's native reasoning fields, Anthropic extended thinking (`ANTHROPIC_THINKING_BUDGET`, off by default — thinking tokens are billed output), Gemini `includeThoughts`, and Claude Code's SDK-default adaptive thinking all stream the same collapsed `reasoning_start`/`reasoning_token`/`reasoning_done` bubble with a real thinking-token count from the provider's own usage breakdown (not an estimate, where the API reports one). Codex surfaces its `--json` `reasoning` item the same way (`CODEX_REASONING_SUMMARY`, default `auto` — free, just a summary of tokens already billed as `reasoning_output_tokens`). Anthropic's `redacted_thinking` blocks (present when thinking content is encrypted rather than shown) are preserved verbatim across turns, as required for a subsequent tool-use turn to validate.
- Error and empty-turn bubble parity across providers — Anthropic no longer throws past its provider loop on a failed stream open or a mid-stream error; both now stream the shared `⚠️` token bubble + `stream_end` every other provider loop uses, instead of surfacing through a separate error path. A single shared "(model produced no response)" fallback (`emitEmptyResponseFallback`, `lib/tools/executor.js`) now covers a genuinely empty or whitespace-only completion on every provider, not just llama.cpp/DeepSeek.
- Honest capability signals for Codex and Claude Code — both build their prompt from the last user message's text only, so an attached image is invisible to the model on these two providers; attaching one now surfaces a visible notice (`providerDropsImages`, `lib/providers/index.js`) at send time instead of the attachment silently vanishing, and the turn continues text-only. Skills reach these two providers through `ctx.getSkillsBlock`: Claude Code gets the skill list and `load_skill`; Codex gets the list with each `SKILL.md` path and reads the file itself.
- Round-table two-agent cross-review until `AGREED` or round cap (`ROUNDTABLE_AGENTS`); both participants are constructed from validated `AgentSpec` definitions derived from the configured provider/model/persona/character, and post-round manifestos from each agent are saved to `var/roundtables/` and served for preview/download
- Background agents: scheduled, chat-less jobs over the store — interval, manual (`POST /api/agents/:id/run`), and codegraph/docgraph file-change (`watcher`) triggers (files that change during a run are given to one more run), steps-mode tool pipelines and freeform `runAgentLoop` jobs, DB-backed (`agent_jobs` table) with per-run history in the `agent_runs` table (newest-first in the agents panel), gated by `APERIO_AGENT_JOBS=on`; freeform jobs store validated `AgentSpec` definitions and legacy provider/persona/character fields are normalized safely on read/write; fresh stores include a disabled `nightly-maintenance` example for embedding backfill and dry-run dedupe (see `background-agents.md`)
- Background-agents UI panel — right-side sidebar with live master switch, per-job trigger/mode/last-verdict, "Run now", and per-job run history (`lib/routes/api-agents.js`, `public/scripts/agents-panel.js`). The job form favors plain English over raw config for non-coders (#169): 7 one-click templates with plain-English labels (nightly/hourly dedup, daily backup, doc/memory/priority digests, code-change changelog), debounce/timeout shown in seconds and preset minutes instead of raw milliseconds, freeform provider/model/timeout collapsed behind an "Advanced" section, steps-JSON parse errors reported with line/column, and job-id/watcher-source/tool hints rewritten in plain English.
- Visual (no-JSON) steps builder (#326) — `steps` mode renders each step as a card with a tool dropdown sourced from the live MCP registry (`GET /api/agents/tools`, `lib/workers/background-job-tools.js`) and dynamic input fields driven by that tool's schema, plus add/reorder (drag handle or up/down)/delete per step; a synchronized raw-JSON `<textarea>` stays available for power users and for registered tools outside the curated visual subset. Steps are validated against the live tool registry at create/update time, not just at run time.
- "What should this job do?" wizard (#327) — a plain-English textarea on the new-job form ("every night, clean up duplicate memories and regenerate their embeddings") posts to `POST /api/agents/wizard`, which asks the active model for a suggested job (trigger + either a steps pipeline restricted to the visual-builder's tool catalog, or a freeform prompt) and prefills the form for review. Suggestions default to `enabled: false`; a malformed or unusable model response fails clearly (502) rather than producing a broken draft, and step-validation warnings surface inline instead of silently being dropped.
- Choose the identity file with `APERIO_IDENTITY_FILE` (default `whoami.md`) — any `.md` file inside `id/` or `var/id/`; a missing file falls back to `whoami.md` with a warning in the log
- Personas via `id/whoami*.md`; 7 domain characters via `id/characters/` (architect, reviewer, security, product, socratic, doctor, space-engineer) overlayable per-agent via `ROUNDTABLE_CHARACTERS`
- Prompt-cache hygiene — a session-frozen memory pointer (count-free, refreshed only at next session start) and a static, locale-aware greeting plus a background llama.cpp KV-cache warm-up (`agent.warmCache()`, gated on the model already being loaded) keep the system prompt's stable prefix byte-identical across turns; per-turn text (retry hints, scope preferences, compressed earlier context, code recall, and on local models the matched skills, plan request, image hints and the session's workspace note) goes into the user turn and is resent byte for byte, never into the system prompt, so the system prompt is the same for every session; the warm-up sends the same tools and thinking setting as the first turn; a retry that stops thinking uses `thinking_budget_tokens: 0`, not the template flag; llama-server runs 2 slots on one KV pool, chat on slot 0 and background jobs (memory insights, agent jobs, wiki refresh) on slot 1, and those jobs wait while a chat turn runs (a running one is stopped and retried after); `npm run prompt-cache:bench` measures the resulting prefix reuse from llama-server's debug log
- Planning loop (experimental, `APERIO_AGENT_PLANNING=on`, off by default) — the model may lead a multi-step turn with a machine-readable `APERIO_PLAN:` JSON block (`steps: [{tool, args, purpose}]` + `parallel` groups reserved for future sub-agent delegation) before calling tools; the plan's tool names are validated against the turn's real tool set, execution is tracked step-by-step against the plan, and any mismatch is reported to the model as a reflection prompt on the next turn rather than blocked (`lib/agent/planning-middleware.js`). Fail-safe by construction: no plan, or an invalid one, and the loop behaves exactly as it does with the gate off. Emits `plan_created`/`plan_step`/`plan_drift` events for the UI and the regression harness. While planning is active the `APERIO_PLAN:` line is filtered out of the streamed reply (`lib/agent/plan-line-filter.js`).
- Sub-agent spawn/delegation (`lib/agent/spawn.js`) — `spawnChild()`/`spawnParallel()` let an agent delegate a task to child agents built from its own `AgentSpec`, running the same `createAgent()`/`runAgentLoop()` path as any other agent. Every child spec is strictly narrower than its parent: `recursionDepth` decrements by one per hop (a spec with none left refuses to spawn further, without throwing) and `toolAllowlist` can never widen, enforced by reusing `lib/agent/bundle.js`'s administrator-narrowing checks via a new `narrowAgentSpec()` export. Each child's events are tagged with a distinct `agent_id` and forwarded into the parent's emitter; a failed or budget-exhausted child resolves as `{ ok: false }` instead of rejecting, so `spawnParallel()` always returns every sibling's result. Every tool call a child makes is checked against its own spec (`lib/agent/spec-permissions.js`): file paths must be inside `filesystem.read`/`filesystem.write` (checked by `lib/routes/paths.js`, so `..` and symlinks cannot escape), memory tools must be inside `memoryScopes` (`user` for the user's memories, `self` for the `self_*` tools), and an empty spec denies everything; shell and script tools and the `codex` provider are refused for a child. `lib/workers/roundtable.js`'s hard-coded two-agent mode is not yet built on top of this (tracked in `A2D.md`).

## Storage
- SQLite + sqlite-vec + FTS5 — zero-config default, single file `var/aperio.db`. On a platform
  with no prebuilt `sqlite-vec` extension (win32-arm64 today) the vector sidecars are created as
  ordinary tables instead: everything keeps working and recall serves full-text results only.
  A database carried between the two kinds of machine is reconciled at open time
- Postgres + pgvector — Docker, for multi-agent/production
- Auto-detect backend (Postgres if Docker running, else SQLite)
- SQLite at-rest encryption — AES-256-GCM, key stored in OS keychain (`APERIO_DB_ENCRYPT=1`)
- Embedding providers: local transformers (default), Voyage AI (cloud)
- Embedding retry queue for resilient vector writes
- Per-store embedding signatures (`vec_meta`) — a provider/model/dimension change marks each
  affected store stale instead of wiping every vector; stale stores keep answering via full-text
  search rather than scoring queries against vectors from a different embedding space
- Resumable reindex — rebuilds stale stores in the background on boot, resumes where it stopped
  after an interruption (one embedding call per row, never two), and leases each store so a
  second process can't reindex it concurrently
- `npm run embeddings:reindex` — operator-triggered rebuild with per-store progress
  (`--status` to report only, `--store a,b` to scope)
- Data portability — `export_data` (portable JSON backup) and `import_data` (idempotent restore, deduplicates by ID/slug, queues embeddings for backfill)
- Private agent-artifact store — immutable SHA-256-verified metadata/content pairs scoped to a chat session or headless run, written atomically with `0700` directories and `0600` files

## Testing large-result artifacts

Run the focused lifecycle and retrieval coverage:

```bash
NODE_ENV=test node --test \
  tests/lib/context/artifactStore.test.js \
  tests/lib/context/toolResultOffload.test.js \
  tests/lib/context/artifactRetrieval.test.js \
  tests/lib/agent/tool-hooks.test.js \
  tests/lib/helpers/sessions.test.js \
  tests/lib/workers/agent-run-prune.test.js \
  tests/lib/workers/agent-scheduler.test.js

NODE_ENV=test node --test tests/db/sqlite.test.js tests/db/postgres.test.js
```

Manual verification: set `APERIO_TOOL_RESULT_OFFLOAD_BYTES=1000`, restart,
have a capable agent read more than 1 KB of text, and verify the bounded preview
and `read_artifact` pagination. Check `[tool-result-offload]` logs and background
run history for byte counts without content. Delete the session and verify its
`var/agent-artifacts/sessions/<session-id>/` directory is gone, then restore the
normal threshold.

## Testing lifecycle middleware

```bash
NODE_ENV=test node --test \
  tests/lib/agent/middleware.test.js \
  tests/lib/agent/model-context-middleware.test.js \
  tests/lib/agent/tool-hooks.test.js
```

The contract suite covers hook ordering, async updates, immutable snapshots,
short-circuiting, registration validation, failure attribution, and `onError`
observer isolation. Tool-hook coverage verifies fencing, taint-to-confirm
propagation, repeated-call and failure-budget stops, unchanged event payloads,
and offload ordering. Model-context coverage verifies that the context stage
leaves the history alone (the whole-turn budget in `tests/unit/context/turn-budget.test.js`
keeps it bounded), memory/skill ordering, canonical tool selection, provider-local serialization,
offload failure isolation, bounded trace eviction, and trace privacy/fail-open
behavior.

## Deterministic assistant-behavior harness

A scripted, fake-model conversation drives the real agent loop, middleware
stack, and tool hooks with no network, no live AI model, and no real MCP
subprocess — so a code change to the loop itself, not a model's judgment
call, is what turns a check red. Six behaviors are checked in under a second:

```bash
npm run test:harness
```

- A normal multi-step task (fetch data, analyze it, save a report,
  double-check it, send it) completes with every step recorded correctly.
- Claiming to have saved a file that was never actually written triggers an
  immediate correction.
- Three broken tool requests in a row stop the assistant before it repeats
  the same mistake again.
- A very large tool result is stored separately instead of flooding the
  conversation, and the assistant can still read it back in pieces.
- After reading content from an untrusted source, the assistant is blocked
  from writing a file in that same turn.
- Trying the exact same failing action three times in a row stops the
  assistant instead of letting it loop forever.

Results are visualized on the "Behavior" dashboard alongside the
coverage/unit/integration/e2e dashboards (`npm run harness:dashboard` →
`docs/benchmarks/harness/harness.html`).

`tests/harness/planning.test.js` extends the same harness to the planning
loop above: a well-formed plan is extracted and tracked step-by-step with no
drift; a plan naming a nonexistent tool is caught every time and never
becomes active while the turn still completes; a genuine mismatch between
the plan and the tool actually called is recorded as drift without blocking
it; every original scenario produces the identical observable event sequence
with the planning gate on and off; and the lifecycle trace confirms the
tool-safety middleware always runs before planning's drift-tracking hook.

`tests/harness/spawn.test.js` covers the sub-agent delegation feature above:
3 parallel scripted children merge their results into the parent's event
stream, each tagged with its own `agent_id`; one child tripping its
tool-failure budget surfaces that to the parent without losing the other two
children's results; a spec at its recursion-depth limit refuses to spawn
without throwing; and a child spec attempting to widen the parent's
`toolAllowlist` is rejected by the same `AgentBundleError` an on-disk
permission bundle would get for the same violation.

## Interfaces
- Web UI: streaming chat, themes, sidebar, code panel, voice input + TTS readout
- Phone layout — on a narrow screen the chat fills the page, the sidebar slides in, and every panel fits
- Inline input autocomplete — ghost-text suggestion accepted with Tab/→
- Skill quick-access chips — one measured row that hides overflow behind a `+N more` chip (click expands to a wrapped panel, `− less` collapses); recomputed on resize; click injects `/skill <name>`
- Branch conversation — labeled "Branch" button plus a discoverable entry in the `+` actions menu, both opening a friendly inline confirm card (replaces the browser `confirm()`); gated by the lite profile
- Model download/load banner — while llama.cpp pulls/loads GGUF weights inside a request, a self-dismissing main-window banner shows live GB and staged `downloading → loading → ready`, fading 5 s after the model is ready; warm models stay silent
- Clickable memory-suggestion chips — save all / pick / none, prompts for ones needing input
- Sessions: persistent (file + DB), pagination, delete
- 26-language Web UI i18n (24 EU + 中文 + 日本語) with flag-based navbar switcher and persistent selection; all locale files match the complete 304-key English baseline
- Locale integrity gate (`npm run i18n:check`) — rejects missing/extra keys and placeholder/HTML drift, and verifies statically referenced UI keys exist
- Response stats badge: answer/thinking tokens, tok/s, elapsed
- Settings → Extras: detect optional skill deps, auto-install pip deps into project venv, guided install for system binaries (`/api/capabilities`)
- Settings overlay — one full-screen configuration surface (schema-driven from the `lib/config.js` registry → `GET /api/config/schema`) with plain-language categories (Provider & Models · Memory & Privacy · Features · Network & Security · Advanced), search, and a Simple↔Advanced toggle; every var is a typed control (toggle/select/number/text/list-chips/secret), DB-backed under `config.<KEY>`, per key, the newest change wins (a changed `.env` line or env var beats Settings at the next start; a later Settings save beats the unchanged line; only a salted hash of each env value is stored), with `APERIO_CONFIG_PRECEDENCE=env` as an opt-in lock that makes every env-set key read-only ("🔒 locked by env"), single restart-to-apply banner, provenance chips (from UI / from .env / default) and a notice when a `.env` line is beaten by a newer DB value; Tier-0 bootstrap/security vars shown read-only ("edit in .env"); provider-scoped fields revealed by `AI_PROVIDER`; on-demand `.env` import of unmanaged vars (`npm run config:sync`, rendered under Advanced); amber rebuild-the-index warning when `EMBEDDING_PROVIDER`/`EMBEDDING_DIMS` change; `npm run gen:env` generates the slim `.env.example` (essentials + START-HERE provider block) **and** the full annotated `docs/config-reference.md` from the same registry; fresh installs default to local `llamacpp` (one curated small model, offered for download) and an unconfigured provider is a loud, explicit notice — never a silent cloud fallback. Specialized configuration views for Allowed folders, Database connections, and GitHub triage are mounted in this overlay and reuse their existing CRUD/path flows.
- Settings from the chat (#728) — `aperio_settings` reads the same registry as the Config page and answers with the exact place, the steps and the state ("set" or "not set" for a secret, never the value); `propose_setting` proposes one change from a short allow list, a card shows the old and the new value, and the server saves it only after the user clicks, with the same checks as the Config page. A change that needs a restart shows a restart button; a switch to a cloud provider first asks what to do with local answers. The terminal gets its own steps and uses `/pending`, `/approve` and `/reject`
- Terminal chat client — standalone or proxy (`lib/terminal.js`); text only (voice/TTS is Web UI only)
- Guided-tour `help` — each command paired with a runnable `try:` example; `examples` toggles the examples (persisted in `var/cli-prefs.json`), `help <command>` shows focused per-command docs
- Localized terminal welcome/help — English by default; `lang <code>` switches and persists (bare `lang` lists all 26 locales), or set `APERIO_UI_LANG` in `.env` (saved pref wins over env); translations overlay `cli_`-prefixed keys in the shared `public/locales/<lang>.json`, falling back to English per-string
- Sticky navbar — a compact, width-aware status strip (model · mode · Docker · storage) reprinted above every prompt; `status` is the on-demand superset (adds language/reasoning/stats/examples)
- `restart` command — bare `restart` starts a fresh session in-process (standalone) or relaunches (proxy); `restart --hard` always re-execs the process, reloading `.env`/config
- MCP server entry point (`mcp/index.js`)
- **Portable agent rules** — Aperio's memory discipline (when the session preload isn't enough and a `recall` is owed, `remember` when asked vs `propose_memory` when the agent noticed it, correcting instead of duplicating, what must never be stored) ships to agents running on other hosts, not just those inside Aperio. One canonical ruleset (`id/agent-rules/aperio-memory.md`) generates adapters for a generic `AGENTS.md`, Cursor (`.mdc`), and Claude Code (skill) into `integrations/agent-rules/` via `npm run gen:agent-rules`; `gen:agent-rules:check` fails CI when a copy drifts from the source

## Security & Hardening
Defenses for the local-first → LAN/hosted threat model (see `security-plan.md`, `SECURITY.md`).

**Agent exfiltration surface**
- Agent permission evaluator — ordered first-match rules with default deny for read, write, execute, network, database, and memory capabilities, plus parent-to-child narrowing checks that reject delegated policies broader than the parent (`lib/security/agentPermissions.js`)
- SSRF egress guard on `fetch_url` + image fetch — blocks loopback/link-local/private addresses, opt-outs `APERIO_ALLOW_INTERNAL_FETCH` / `APERIO_EGRESS_ALLOWLIST`; egress logging
- Shell allowlist hardening — rejects node/python inline-eval, `find -exec`, non-read-only git, git options that run programs (`-c`, `--config`, `--upload-pack`, `--receive-pack`, `--exec`), file args outside the allowlist; `curl` removed
- OS sandbox for scripts and the shell (#690) — see the Shell section; the `claude-code` provider runs with every SDK built-in tool turned off, so it uses only Aperio's sandboxed tools
- Prompt-injection defense — output of external/read tools fenced as `UNTRUSTED EXTERNAL CONTENT`; per-turn taint flag; tainted-turn writes routed through the confirm gate
- Confirm-on-write gate — `write_file` / `edit_file` / `append_file` execute directly for any target already inside the allowed-folders list (`APERIO_ALLOWED_PATHS`, which grants read and write alike); two-phase token-confirmed only when the turn is tainted by untrusted content (edit shows a capped unified diff); `delete_file` always uses the same durable approval path regardless of taint
- Durable interrupt persistence — the store and service layer can preserve pending sensitive actions across restart, validate decisions, expire stale descriptors, and atomically claim approved/edited actions before execution; file write/delete confirmations and `db_execute` database writes use it now, with API/UI decisions for approve, edit, reject, and respond
- Secret deny-list — `read_file` / `edit_file` / attachments refuse `.env*`, `id_rsa`, `.pem`/`.key`, and known credential files before any extension check
- Attachment size/count budget — one limit (`APERIO_ATTACHMENT_MAX_MB`, `APERIO_ATTACHMENT_MAX_COUNT`) shared by the web UI, the terminal client and the server. Both clients check before reading, so an oversized file is never loaded or base64-expanded; `processAttachments` re-checks as the authority. The WebSocket frame cap is derived from the same budget, so an oversized payload gets a stated refusal instead of a dropped connection

**Secrets & privacy**
- `.env` written `0600` with injection-safe quoting; default Postgres password hard-fail (`APERIO_ALLOW_DEFAULT_DB_PASSWORD` opt-out)
- Secret redaction (PEM keys, API tokens, JWTs, URI passwords) at every cloud-provider send boundary; local llama.cpp skipped
- Oversized tool results are secret-redacted before entering the private artifact store; previews are generated from the redacted copy
- Memory sensitivity tiers: `tier: 1` (normal, always shared), `tier: 2` (sensitive, withheld or PII-redacted on cloud), `tier: 3` (private, never leaves the machine). Legacy `local-only` tag maps to tier 2.
- Cloud sensitive mode (`APERIO_CLOUD_SENSITIVE_MODE`): `withhold` (default — tier-2 filtered on cloud) or `redact` (PII-scrubbed via `lib/privacy/redact.js`)
- PII redaction library — EMAIL, PHONE, CARD, IBAN regex-based detection; server-side redact before cloud send, restore on return
- Memory dedup worker gated to local provider (`APERIO_CLOUD_MEMORY_WORKERS` opt-in)
- At-rest `0600` perms + secret scrubbing for sessions, handoffs, and error logs
- SQLite at-rest encryption — AES-256-GCM with key in OS keychain (macOS Keychain, Linux libsecret, Windows DPAPI); plaintext in `$TMPDIR` only while running; auto-migrates existing plaintext DB on first enable; DELETE journal when encrypted (no WAL plaintext leakage); crash recovery from leftover temp files (`APERIO_DB_ENCRYPT=1`)

**Network & hosting**
- DNS-rebinding / Host + cross-site Origin guard + `X-Aperio-Client` requirement on state-changing `/api` (`APERIO_ALLOWED_HOSTS`)
- Opt-in login for the whole app with any OIDC server, Keycloak by default (`APERIO_REQUIRE_AUTH=on`): OIDC code flow with PKCE, role check on any claim (`APERIO_OIDC_ROLE_CLAIM`), extra scopes such as `groups` for Okta (`APERIO_OIDC_SCOPES`, `openid` always sent), allow-lists for servers without roles such as Google (`APERIO_OIDC_ALLOWED_EMAILS` with checked emails only, `APERIO_OIDC_ALLOWED_DOMAINS` by the `hd` claim), sign out in the power menu, fails closed; setup in `id/reference/aperio-live.md`
- Opt-in shared-secret auth gate on `/api` + WS (`APERIO_AUTH_TOKEN`; Bearer / header / query, constant-time compare)
- Static `/scratch` and legacy read-only `/uploads` mounts gated by a per-process cookie (or auth token)
- Rate limiting on setup + indexing/import endpoints; Helmet headers; 256 kb JSON body cap
- Opt-in TLS/HTTPS (`APERIO_TLS_CERT` + `APERIO_TLS_KEY`, fail-loud on partial config)
- Opt-in AES-256-GCM encryption at rest for chats and saved tool results (`APERIO_SESSION_KEY`)
- Frontend supply-chain gate (`npm run check:sri`) — fetches every CDN asset pinned with an `integrity` attribute in `public/*.html`, recomputes the digest, and rejects a stale hash or a URL pinned to two different hashes across pages; a fetch failure warns instead of failing, so a CDN outage never blocks a build
- Self-hosted frontend vendor assets — Prism, D3 and the Bootstrap Icons stylesheet + `.woff2` fonts are served from their pinned npm packages via `/vendor/…` routes rather than a CDN, because Subresource Integrity does not cascade to the grammar files and font files those assets go on to request; the Mermaid bundle is the only CDN asset left, and CSP trusts `cdn.jsdelivr.net` in `script-src` alone
- Crash breaker (sliding window → supervised restart); scrubbed terminal error handler with correlation id
- DB access via table-name whitelist
- Private/incognito UI launch with default-browser fallback (`APERIO_BROWSER`: firefox/firefox-dev/librewolf/mullvad/chrome/chromium/brave/edge/tor/ddg); opt-in dedicated browser profile isolating cookies/storage/extensions (`APERIO_BROWSER_ISOLATED=1`)

## Onboarding & Install (Aperio-lite)
- Browser setup wizard (`public/setup.html`) driven over `/api/bootstrap/stream` — provider choice, llama.cpp, model download, DB, all without editing config files; `file://` guard redirects users who open the page directly instead of via the launcher
- Vendored llama.cpp — installs a private, pinned, checksum-verified `llama-server` copy into `vendor/llamacpp` (never system-wide); Docker keeps it with the model cache in the persistent `/app/var` volume; idle auto-shutdown watchdog + in-app Quit
- One-click launchers (`.github/lite/`): `START.sh` (macOS/Linux) / `START.bat` (Windows) do only what a browser can't — ensure Node + `npm install`, then start — and drop a hidden-window "Aperio" Desktop launcher for later runs
- Uninstaller (`uninstall.sh` / `uninstall.bat`) — stops the server + our vendored llama.cpp, removes `vendor/` · `node_modules/` · `var/` · `.sqlite/` + the Desktop launcher, offers to delete the downloaded model, and leaves system Node untouched (honest "left behind" wording via `nodePreexisting` in `bootstrap.lock`)
- Lite profile (`APERIO_LITE=on`) — SQLite + transformers + docgraph defaults, essentials-only Web UI with a runtime **Advanced** escape hatch, and non-coder starter memories + a self-contained `public/help.html`
- Release packaging (`cd.release.yml`) — versioned `aperio-lite.zip` (launchers + how-to staged at the archive root) published to the latest GitHub release under a stable URL

## Ops
- CI: CodeQL, Codecov, SonarQube Cloud, Codacy, Dependabot (npm + github-actions), `npm audit` (high-severity gate)
- Quiet test reporter gated on `APERIO_AGENT_RUN` (summary-only output for agent runs)
- Graceful shutdown with ONNX cleanup and a time limit of about 10 seconds; the database is closed also when another step fails
- A failed start cleans up after itself: the setup page shows the reason and a "Try again" button, a later start stops with an error
- RAM-based model recommendation (setup wizard + terminal model picker)
- Local-engine hardware/perf profiles (`APERIO_LOCAL_PERF_PROFILE`: balanced/fast-low-vram/long-context/quality) — MoE-aware model pick, KV-cache quantization + flash attention + single-resident-model on tight VRAM, raised context ceiling for long-context, biggest-model-RAM-allows for quality; best-effort VRAM detection (macOS unified memory, `nvidia-smi`, else unknown)
- Measured model-vision detection — vision is read from the model file on disk (a cached `mmproj*.gguf` sibling), not a hand-kept name list; a native-vision main model omits the dedicated bridge, a blind one gets gemma-4-E4B as its eyes; when the two can't fit together, the router keeps both entries but uses `models-max = 1` to swap them on demand, with the selected mode logged at startup; a cloud text-only provider (DeepSeek) starts the local vision engine on demand the first time a turn needs it, unless `VISION_PROVIDER` is `cloud` or `off`
- `npm run local:bench` — short + medium fixed-prompt benchmark against the local llama.cpp engine; reports load overhead, prompt/gen tok/s, served context, profile, model, and a recommendation string (issue #222)
- `npm run memory:baseline` — memory-compaction WS0 baseline (issue #286): against a throwaway seeded in-memory SQLite DB, reports token cost of the self-memory preload, the (content-free) session-memory pointer, and formatted `recall` payloads, plus recall hit-rate@k scored separately for semantic and full-text search modes; results append to `var/memory-compaction/baseline.tsv`
- Model-tier pilot benchmark — runs fixed tool-use qualification cases against a
  selected local llama.cpp model and RAM tier in an isolated temporary SQLite
  app/workspace, records readiness, tool sequence, state assertions, timings,
  context-limit evidence, and private logs under `var/benchmarks/model-tiers/`
- Model-tier campaign execution — sequentially runs the validated catalog's 24
  tier/model placements from private plans, with a non-live dry-run mode and
  private execution ledgers; individual cases can be audited with
  `npm run model-tier:pilot -- --model <id> --tier <8|16|24|32> --case <id>`
- Model-tier audit policy — retains a five-minute default case deadline and tests
  tiers in descending `32 → 24 → 16 → 8` order; two genuine top-tier
  failures stop the audit after artifact collection, while invalid readiness
  evidence is rerun instead of being treated as a model failure; high-tier
  audits prioritize `gemma4-26b-a4b-ud-q4kxl` and `gemma4-e4b-ud-q4kxl`
- Model-tier evidence review — offline finalist manifests and full-exam tier
  decisions from validated campaign artifacts; raw evidence remains private
  under `var/`, and pilot evidence alone cannot promote an installer default
- Model-tier dashboard export — automatically writes a metrics-only
  `dashboard-data.js` beside each private run and replaces the latest copy at
  `docs/benchmarks/pilot/qualification-data.js`, which
  `docs/benchmarks/pilot/qualification.html` loads automatically; prompts, answers,
  memories, paths, and transcripts are excluded
- Model-tier diagnostics — persisted retry transcripts and timeout evidence
  distinguish generic loop deadlines, explicit llama.cpp context-limit
  failures, harness/readiness failures, and valid completions; terminal context
  overflows are invalid infrastructure evidence and are never counted or
  retried as model-behavior failures
- Context-safe local tool chains — schema costs are budgeted against the served
  window, complete llama.cpp requests retain headroom, newly appended recall
  results feed the next trimming decision immediately, and oversized recall
  previews prefer narrower retrieval before loading a full artifact
- Evidence-gated slow-turn diagnostic — after 3 consecutive local turns below a real-tok/s floor (llama-server's own reported `timings`, not wall-clock), a one-shot UI hint suggests a profile/context change; never fires for cloud providers
- Docker production config (`docker/docker-compose.prod.yml`)
- Automatic deploy to a k3s Raspberry Pi — after a green build, GitHub's signed webhook makes the Pi download the new image and restart Aperio
- Test suite via `npm test` — unit, integration, e2e, the agent-loop harness,
  the doc-intelligence suite, and the continuous-audit gates; e2e and audit
  gates can also run independently with `npm run test:e2e` and
  `npm run test:audit` (the latter also has its own CI workflow)
- Real-app E2E route coverage expansion (`npm run test:e2e:real`):
  agent job lifecycle, session lifecycle, data import round-trips, WS
  `resume_session`/`switch_model`/`set_paths`, the memory inbox, file-write
  interrupts, and a code graph smoke test — plus a scripted real-MCP
  tool-call capability in the test-agent stub so tool-only surfaces
  (`propose_memory`, `write_file`) are reachable at all under `injectAgent`
