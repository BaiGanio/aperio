# Architecture

## Directory Structure

```
aperio/
├── server.js              # Thin production entrypoint — loads .env, installs error
│                           # handlers, delegates to lib/server.js createApp()
├── lib/server.js          # Callable composition root — createApp() builds Express +
│                           # HTTP + WebSocket + lifecycle. Accepts { skipBoot,
│                           # injectAgent, autoListen } for test isolation.
├── lib/server/            # browser.js, ws.js, shutdown.js (existing) plus
│                           # hydrateRuntime.js, graphWatchers.js, roundtable.js,
│                           # backgroundWorkers.js, locale.js, setupRoutes.js,
│                           # bootOnce.js + cleanup.js (a failed start) —
│                           # bootApp()'s domain boundaries, split out per #307 Phase 4
├── bootstrap.js           # First-run setup wizard (DB init, config, embeddings)
├── lib/
│   ├── agent/             # Agent orchestration: providers, tool profiles, hooks
│   ├── config.js          # Configuration registry (every knob in one place)
│   ├── config-resolver.js # Resolve config from DB / env / defaults (per key, the newest change wins)
│   ├── config-sync.js     # Sync hand-edited .env vars into the DB settings
│   ├── config-fields.js   # One description and state per setting, for the Config page and the settings tool
│   ├── settings-guide/    # Answers about settings: search, screen map (places.js), the list the chat may change
│   ├── load-env.js        # Early env loading (before the full config stack)
│   ├── terminal.js        # Terminal chat client entry point
│   ├── terminal/          # Terminal UI (REPL, streaming, formatting)
│   ├── context/           # Context assembly (system prompt, memories, wiki, skills)
│   ├── agent/providers/   # Provider loops (Anthropic, llama.cpp, DeepSeek, Gemini, Claude Code, Codex)
│   │   └── codex-turn-meter.js # Codex per-turn work accounting and guardrails
│   ├── providers/         # Provider/model resolution and schema helpers;
│   │                      # model-facts.js holds the DB-hydrated sizing snapshot
│   ├── streaming/         # SSE + WebSocket streaming to the browser
│   ├── tools/             # Agent-side tool implementations (browser-facing)
│   ├── handlers/          # WebSocket message handlers (chat, tool calls, etc.)
│   ├── routes/            # Express API routes + path validation (paths.js)
│   ├── emitters/          # Event emitters for tool lifecycle, agent events
│   ├── helpers/           # Cross-cutting: logger, embeddings, auth, net guard, TLS, browser launcher
│   ├── workers/           # Background workers (embedding queue, etc.)
│   ├── utils/             # Pure utilities (path resolution, token counting, etc.)
│   ├── codegraph/         # Code symbol graph: tree-sitter index (extract-*, indexer, backends/),
│   │                      #   confidence-aware edges + synthetic file nodes (resolve.js), shared
│   │                      #   traversal (graph.js), native Louvain/SCC analysis (analysis.js),
│   │                      #   lazy revision-invalidated persistence (analysisService.js)
│   ├── docgraph/          # Document graph (full-text + vector index)
│   └── db-connect/        # External DB connection management
├── mcp/
│   ├── index.js           # MCP server entry point (stdio transport)
│   └── tools/             # MCP tool registrations (memory, files, web, shell, office, wiki, codegraph, docgraph, github, data, database, image, settings)
│       └── shell/         # OS sandbox (sandbox.js), child env, run_shell grammar, git init/clone, ask cards (sandboxAsk.js, netAsk.js)
├── db/
│   ├── index.js           # Store factory (auto-detects SQLite vs Postgres)
│   ├── mixins.js          # composeStore(): applies the per-domain store mixins below.
│   │                      # Both backends compose the SAME six, under the same names
│   ├── sqlite.js          # SQLite adapter (better-sqlite3 + sqlite-vec + FTS5)
│   ├── sqlite/            # SQLite internals
│   │   ├── store.js       # The store class: bootstrap (init/encrypt/migrate/seed),
│   │   │                  # memories CRUD, pending inbox, table browser, settings
│   │   ├── portability.js     # exportAll / importAll
│   │   ├── vectorMeta.js      # vec_meta signature + reindex lease + vec0 resize
│   │   ├── selfMemories.js    # the agent's walled-off self_memories store
│   │   ├── agentJobs.js       # background-agent jobs + run history
│   │   ├── agentInterrupts.js # durable human-decision interrupts
│   │   ├── issueTriage.js     # issue-triage ledger
│   │   ├── mappers.js     # row → object mappers and shared column helpers
│   │   ├── wiki.js        # SqliteWiki sub-store (also drives self_wiki_*)
│   │   ├── search.js      # recall: BM25 / cosine / RRF fusion
│   │   ├── encryption.js  # decrypt-in-place helper for the encrypted-DB path
│   │   └── vecSupport.js  # sqlite-vec availability + plain-table fallback and
│   │                      # sidecar reconciliation for platforms with no prebuilt build
│   ├── postgres.js        # Postgres adapter (pg + pgvector)
│   ├── postgres/          # Postgres internals — mirrors db/sqlite/ file-for-file for
│   │                      # the six mixins above, plus store.js/mappers.js/search.js
│   ├── migrate.js         # Postgres migration runner
│   ├── migrate-sqlite.js  # SQLite migration runner
│   ├── migrations/        # Postgres SQL migrations (001_init.sql, ...)
│   ├── migrations-sqlite/ # SQLite SQL migrations (mirrors migrations/)
│   │                      # 011_model_facts seeds the curated model catalog
│   ├── tables.js          # Table definitions
│   ├── types.js           # Shared DB types
│   ├── encrypt.js         # AES-256-GCM database encryption (keychain-backed)
│   ├── memory-seed.js     # Seed data for memory system
│   ├── seed-corrections.js # Corrects old seed texts in existing databases, never a note the user edited
│   └── wiki-seed.js       # Seed data for wiki system
├── skills/                # Agent skill definitions (~30+ skills)
├── public/                # Web UI (SPA: index.html, setup.html, CSS, JS, i18n)
├── tests/                 # Node.js native test runner tests
├── docker/                # Docker Compose files (dev + prod)
├── docs/                  # GitHub Pages site + docs assets
├── id/                    # Agent persona files (whoami.md, characters/, reference/)
├── var/                   # Runtime data (sessions, session/run scratch, legacy uploads, logs, DB files, plans,
│                           # plus the writable overlays: var/skills/ and var/id/)
├── scripts/               # Build/utility scripts
└── .github/               # CI/CD workflows, lite installer, contributor data
```

## Data Flow / Request Lifecycle

Every request — whether from the Web UI, terminal client, or an external MCP host — follows the same path:

```
Browser / Terminal / MCP host
  │
  ├─ Web UI ───────────► server.js (Express + WebSocket on :31337)
  │                        │
  ├─ Terminal client ───► lib/terminal.js
  │                        │
  └─ MCP host ─────────► mcp/index.js (stdio transport, standalone)
                           │
                    ┌──────┴──────┐
                    ▼              ▼
              lib/handlers/   lib/agent/index.js
              (WS message      (orchestrator: picks provider,
               routing)         assembles context, wires tools)
                    │              │
                    ▼              ▼
              lib/streaming/  lib/context/        lib/agent/providers/
              (SSE + WS)      (system prompt,      (Anthropic loop,
                               memories, wiki,      llama.cpp loop,
                               skill list)          DeepSeek loop, …)
                                                     │
                                                     ▼
                                               mcp/tools/
                                               (memory, files, web,
                                                shell, wiki, codegraph,
                                                docgraph, github, …)
                                                     │
                                                     ▼
                                               db/ (SQLite or Postgres)
```

### Generated artifact ownership

Generated files are owned by the conversation or standalone run that created
them; model-supplied filenames are display names, not internal destinations.
The web and terminal agents override the MCP-advertised XLSX/DOCX generators
with trusted in-process handlers so the active AsyncLocalStorage scratch context
is preserved without exposing a writable workspace argument to the model.

```text
Web/terminal session ──► host generator ──► var/scratch/<session-id>/
                                      └──► /scratch/<session-id>/<artifact>

Inbound image/scanned PDF ───────────────► var/scratch/<session-id>/attachments/

Standalone MCP run ─────► MCP generator ─► var/scratch/mcp-<run-id>/
                                      └──► retention sweep

Legacy download card ────────────────────► /uploads (read-only compatibility)
```

Deleting or pruning a session recursively removes its generated files and
attachments. Standalone `mcp-*` workspaces use `SESSION_RETENTION_DAYS`. Both
static routes remain cookie/auth protected, and preview/reveal resolution uses
realpath containment checks before opening an artifact.

**Key insight**: the agent orchestrator (`lib/agent/index.js`) and the MCP server (`mcp/index.js`)
share the same tool implementations and `db/` store. When the agent calls a tool internally,
it hits the same code path as an external MCP client — there's only one implementation of each tool.

**Standalone MCP mode** (`npm run mcp`): starts `mcp/index.js` directly via stdio transport.
No Express server, no WebSocket, no browser. This is how external agents (Claude Desktop,
Codex CLI, CodeWhale, etc.) connect.

### Model facts hydration

Curated llama.cpp sizing facts live in the `model_facts` table, seeded by paired
`011_model_facts.sql` migrations in SQLite and Postgres. `db/index.js` hydrates those rows
into an immutable process-local snapshot after migrations complete. This preserves the
synchronous sizing API used by preset construction, setup specs, progress reporting, and
RAM budgeting without keeping a second hand-maintained source-code catalog.

Resolution is: `APERIO_MODEL_FACTS_OVERRIDES` from effective DB/.env config, then cached
GGUF inspection, then the hydrated `model_facts` catalog, then conservative generic facts.
The setup specs route opens the selected store before reading facts; the pre-database Ollama
migration gate reads replacement model IDs from the config registry and does not depend on
the catalog.

### Sub-agent delegation

`lib/agent/spawn.js` (`spawnChild()`/`spawnParallel()`, agent-harness-epic WS2) lets an
agent delegate a task to child agents instead of hard-coding a second multi-agent mode.
A child is just another `createAgent()` call, built from an `AgentSpec` (`lib/agent/spec.js`)
that is strictly narrower than its parent's:

```text
parent AgentSpec ──narrowAgentSpec()──► child AgentSpec ──createAgent()──► child agent
      │                (lib/agent/bundle.js)                                    │
      │  recursionDepth − 1, toolAllowlist ⊆ parent's                           │
      └──────────────────────── agent_id-tagged emitter ◄───────────────────────┘
                                  (forwarded into the parent's own event stream)
```

`narrowAgentSpec()` is the same permission-narrowing machinery `loadAgentBundle()` uses for
on-disk agent bundles (an `AgentBundleError` if a child ever tries to widen `toolAllowlist`,
filesystem, or memory-scope access beyond its parent), extracted into a reusable export for
exactly this purpose. `recursionDepth` is a decrementing budget, not a depth counter: a spec
with `0` left refuses to spawn further — a graceful, parent-visible refusal rather than a
thrown error — while `concurrency` caps how many children `spawnParallel()` runs at once.
A child is also held to its spec at run time. `spawnChild()` passes
`enforceSpecPermissions: true` to `createAgent()`, and `callTool()` then runs
`lib/agent/spec-permissions.js` before every tool call, preflight auto-recall included:

| Check | Rule |
|-------|------|
| File paths | must be inside `filesystem.read` (reads) or `filesystem.write` (writes); checked with `isUnder()` from `lib/routes/paths.js`, so `..` and symlinks resolve first |
| Memory tools | `user` scope = `recall`, `remember`, `propose_memory`, `update_memory`, `forget`, …; `self` scope = the `self_*` tools; recall tools are read, the rest write |
| Shell and scripts | `run_shell`, `run_node_script`, `run_python_script` are refused |
| Provider | `codex` is refused: it calls the MCP server itself, past `callTool()` |

An empty `filesystem` or `memoryScopes` denies everything. A refused call returns a
`❌ Permission denied` tool result; it never reaches the tool.
A child that fails, including tripping its own tool-failure budget, resolves as `{ ok: false }`
instead of rejecting, so a parent turn driving several children completes with whatever
results land. `lib/workers/roundtable.js` (a hard-coded, pre-created two-agent mode) predates
this and is not yet refactored onto it — see `A2D.md`.

## Module Coupling Map

Not every directory boundary is a clean module boundary. These implicit couplings are
load-bearing — changing one side without the other breaks things in non-obvious ways.

| Coupling | Why it matters |
|----------|----------------|
| `lib/agent/index.js` ↔ `lib/context/` | The orchestrator assembles context (system prompt, memories, skills). Context assembly defines the prompt shape used by all providers — a change here changes agent behavior everywhere. |
| `lib/agent/index.js` ↔ `lib/agent/providers/*` | One orchestrator drives six provider loops. Each loop expects the same tool schema format and message structure from the orchestrator. |
| `mcp/tools/*` all depend on `mcp/index.js` ctx | Every tool registration file receives the same `ctx` object. Adding/removing/renaming a field in `createContext()` silently breaks any tool that uses it. |
| `lib/routes/paths.js` → all file operations | Every `read_file`, `write_file`, `edit_file`, and shell tool gates through `paths.js`. A path traversal bug here is a security bug everywhere. |
| `db/migrations/` ↔ `db/migrations-sqlite/` | Must stay in lockstep. A migration in one but not the other causes silent schema drift between backends. |
| `db/sqlite/*` ↔ `db/postgres/*` (store mixins) | `db/index.js` is a factory: callers hold one store and call methods on it, so the two classes must expose the SAME public method names. The six per-domain mixins are mirror-named on both sides for that reason — a method added to one backend and not the other is the storage-layer twin of migration drift, and fails only at runtime on whichever backend the user runs. `tests/unit/db/store-surface-parity.test.js` asserts both directions and needs no database running. |
| `db/index.js` → `lib/providers/model-facts.js` | Store initialization runs migrations and hydrates the process-local model-facts snapshot before synchronous llama.cpp sizing consumers execute. |
| `lib/config.js` → `scripts/gen-env-example.js` | The config registry is the single source of truth; `gen-env-example.js` walks it to regenerate both the slim `.env.example` (only `envTemplate` keys) and the full `docs/config-reference.md`. Adding a config key without running the generator breaks CI (`gen:env:check` gates both files). |
| `public/scripts/settings-overlay.js` → `paths-panel.js`, `db-connections-panel.js`, `github-triage-panel.js` | The Settings overlay owns the configuration navigation while the specialized modules retain their existing path, connection CRUD, secret masking, and triage behavior. Their DOM is mounted as overlay category views; do not duplicate those controls in the Settings drawer. |
| `lib/settings-guide/places.js` ↔ `public/index.html`, `public/scripts/settings-overlay.js` | The settings tool tells the user where to click. The names must match the page; `tests/unit/lib/settings-guide.test.js` fails when a name changes. |
| `lib/handlers/settings/proposals.js` ↔ `lib/helpers/saveSetting.js` ↔ `lib/routes/api-settings.js` | A change approved in the chat and a change on the Config page use the same save checks. |
| `lib/config-resolver.js` → `lib/agent/mcp-connect.js`, `lib/agent/providers/codex.js` | `envForToolProcess()` tells a child process which values came from Settings. Without it the child takes them for locked environment values. |
| `lib/agent/index.js` ↔ `lib/workers/skills.js` | The skill list in the system prompt and `load_skill` read the skill index. Skill behavior changes propagate to every conversation. |
| `lib/agent/index.js` ↔ `lib/agent/loaded-tools.js` / `tool-search-runtime.js` | Each conversation's loaded tools, in load order, decide the tool list of every turn. On llama.cpp the core tools at the top must stay the same; loaded tools go into the chat through `lib/agent/providers/llamacpp-tool-layout.js`. |
| `lib/helpers/llamacpp/lateToolsTemplate.js` ↔ `lib/agent/providers/llamacpp-tool-layout.js` | The patched chat template reads the `aperio_tools` template kwarg that the layout builds (`base` tools, `late` tools with a message index). Change the kwarg shape in both or neither. |
| `server.js` → `lib/handlers/` → `lib/agent/index.js` | The Express/WS server routes messages through handlers into the agent orchestrator. The WebSocket message protocol between `public/index.js` and `lib/handlers/` has no formal schema — both sides must agree on message shapes. |

## llama.cpp prompt cache

llama.cpp reuses its cache only for the part of the prompt that did not change.
Hybrid models (Qwen4, Qwen3.5/Ornith) cannot reuse part of it: any change near
the start means the whole prompt is read again. So on a local provider the start
of the prompt stays the same for the whole session:

- **Tools.** At start-up `lib/helpers/llamacpp/preset.js` reads the main model's
  chat template from its GGUF, patches it (`lateToolsTemplate.js`, families
  Qwen4, Qwen3.5, Gemma 4) and passes it as `chat-template-file`. Each request
  sends `chat_template_kwargs.aperio_tools`: `base` (the core tools, fixed) and
  `late` (loaded tools, each with the index of the user message it goes before).
  The template renders `base` at the top and each late tool as a short system
  note inside the chat. A tool whose full schema is still in a kept `tool_search`
  result gets no note. An unknown template is not patched and keeps the old order.
- **System prompt.** Only the fixed parts go there: base prompt, deferred-tool
  list, skill list, memory pointers and provider tag. It is the same for every
  session. The session's workspace note and the turn parts (matched skills, the
  plan request, image hints) go into the user message (`appendTurnContext` in
  `lib/agent/user-turn.js`), once per kept history.
- **Warm-up.** `warmCache` sends the same system prompt, base tools and thinking
  setting as the first real request, so the first turn reads only its own message.
- **Slots.** llama-server runs 2 slots sharing one KV pool (`parallel = 2`,
  `kv-unified = true`). Chat requests use slot 0; background `complete()` calls
  (memory insights, extraction, agent jobs, wiki refresh) use slot 1, so they
  never push the chat out of the cache. While a chat turn runs, those calls wait
  (`lib/helpers/llamacpp/chatActivity.js`, at most 2 minutes); a call already
  running when a turn starts is stopped and retried after the turn (at most 3
  tries). The MCP `extraction_apply` fallback is not held: it runs only inside a
  chat turn, while the model waits for its result, so it never overlaps chat
  generation.
- **Retries.** A retry that must stop the model thinking sends
  `thinking_budget_tokens: 0`, not `enable_thinking: false`: the template flag
  changes the first line of the prompt on Qwen4 and Gemma 4, the budget does not.

Check it with `APERIO_LOG_CACHE_FINGERPRINT=on`: `sysHash` and `layoutBaseHash`
must not change within a session.

## llama.cpp MTP drafting

Some models ship a small helper that guesses the next tokens (multi-token
prediction). The main model checks the guesses, so code comes out faster.
`lib/helpers/llamacpp/mtp.js` adds `spec-type = draft-mtp` and
`spec-draft-n-max = 3` to the model's preset section when all of these are true:

- **The cached model has MTP.** Its GGUF has `.nextn.` tensors (the `mtpHead`
  fact), or an `mtp-*.gguf` drafter is in the same folder. The model name is not used.
- **llama-server knows it.** `llama-server --help` lists `draft-mtp`. An older
  build refuses to start on an unknown preset key, so the keys are left out.
- **`LLAMACPP_MTP` is not `off`.**

The vision bridge never drafts. A model that is downloaded during this start is
not on disk yet, so it drafts from the next start.

## Vector store lifecycle

Every vector-bearing store — `memories`, `wiki`, `self_memories`, `codegraph`,
`docgraph` — carries its own row in `vec_meta` recording the embedding
signature (`provider:model:dims`) its vectors belong to, plus a status:

```
current  ──signature no longer matches configuration──▶  stale
stale    ──reindex driver claims the store and clears it──▶  reindexing
reindexing ──every row re-embedded──▶  current
```

Only a `current` store is vector-searchable. `stale` and `reindexing` both
degrade to full-text search, because a partially reindexed store holds a mix of
old- and new-space vectors and scoring a query against those produces confident
nonsense rather than a visible error. `lib/helpers/vecMeta.js` owns the rules;
both DB backends only do row CRUD, so they cannot drift.

Detection runs from every entry point that opens a store —
`lib/server/hydrateRuntime.js`, `mcp/index.js`, and the reindex CLI. Detection
never deletes: a signature change marks stores stale and leaves their vectors
in place. The single exception is a dimension change, where vec0 tables and
pgvector columns are physically fixed-width and storage must be recreated
before anything can be written at the new width.

Rebuilding is handled by `lib/embeddings/reindex.js`. It clears a store's
vectors exactly once, on the `stale → reindexing` edge, after which "rows still
needing work" is just the without-embeddings scan each store already has — so an
interrupted run resumes from where it stopped and costs exactly one embedding
call per row no matter how often it is killed. Each store is claimed under a
lease (`reindex_owner`/`reindex_expires_at`) so the server's background rebuild
and an operator's `npm run embeddings:reindex` cannot process the same store at
once; a crashed runner's lease expires and the store is reclaimed.

The HTTP server rebuilds in the background on boot. MCP processes deliberately
do not — they are spawned per agent session, so several can be alive at once and
each running its own reindex would multiply embedding calls; they report the
stale stores and leave the work to the server or the CLI.

## Key Files Reference

| File | Purpose |
|------|---------|
| `server.js` | Express + WebSocket server, bootstrap flow, locale detection |
| `bootstrap.js` | First-run setup: DB init, config wizard, embeddings download |
| `lib/config.js` | Configuration registry — single source of truth for all settings |
| `lib/config-resolver.js` | Resolves config from env / DB / defaults: per key, the newest change wins; `APERIO_CONFIG_PRECEDENCE=env` locks env values |
| `lib/agent/index.js` | Agent orchestration — creates AI clients, wires tools, manages sessions |
| `lib/agent/spec.js` | AgentSpec validation/normalization — the runtime contract for chat, background, and delegated agents |
| `lib/agent/spawn.js` | Sub-agent spawn/delegation — `spawnChild()`/`spawnParallel()` |
| `mcp/index.js` | MCP server entry — creates context, registers all tools, stdio transport |
| `db/index.js` | Store factory — auto-detects SQLite or Postgres |
| `lib/providers/model-facts.js` | DB-hydrated llama.cpp sizing catalog and override/GGUF/fallback resolution |
| `lib/helpers/llamacpp/mtp.js` | Detects MTP models and adds the drafting keys to the llama.cpp preset |
| `lib/routes/paths.js` | Path resolution and validation for all file operations |
| `lib/helpers/embeddings.js` | Embedding generation (transformers or Voyage) |
| `lib/helpers/vecMeta.js` | Per-store embedding signature state machine (current/stale/reindexing) |
| `lib/embeddings/reindex.js` | Resumable, leased reindex driver |
| `lib/helpers/logger.js` | Winston logger with daily rotation |
| `lib/context/` | Context assembly — system prompts, memory injection, skills |
| `lib/agent/providers/` | Provider loops, including Claude Code and Codex CLI |
| `lib/providers/` | Provider/model resolution and shared schema helpers |
| `public/index.html` | Web UI SPA shell |
| `public/index.js` | Web UI main client script |
| `id/whoami.md` | Agent identity, loaded into every system prompt (the file name lives in `lib/agent/identity-files.js`) — bundled default; a UI edit is saved to the `var/id/whoami.md` overlay, which wins when present (delete it to restore the default) |
| `id/reference/whoami-old.md` | The former long developer identity, kept for reference — not loaded |
