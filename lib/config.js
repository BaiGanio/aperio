// lib/config.js
//
// Single source of truth for every user-facing configuration variable in
// Aperio. Issue #167, Phase 1.
//
// Nothing here reads or resolves values yet — this file is pure metadata. A
// later phase adds the resolver (DB > real env var > default) and a boot-time
// step that injects DB-stored values into process.env before the app loads, so
// the ~280 existing `process.env.X` reads keep working unchanged. Because the
// model is "restart to apply", there is no hot-reload machinery and only two
// tiers:
//
//   tier 0  → bootstrap / secret. Read from .env ONLY (the resolver itself
//             needs some of these to even open the DB). Shown read-only in the
//             eventual Settings UI.
//   tier 1  → editable in the Settings UI, persisted to the DB, restart to
//             apply. Per key, the newest change wins: an env value changed
//             since the last boot beats the UI, a later UI save beats the env
//             (#632). The UI labels each value's source.
//
// `scripts/gen-env-example.js` walks this registry to regenerate
// `.env.example` and the full reference. It NEVER touches a real `.env` — technical users who edit
// `.env` by hand keep that file; the generator only refreshes the template.
//
// Deliberately excluded (set by the OS or the app itself, never by a user):
//   HOME, APPDATA, NODE_ENV, APERIO_PROC_ROLE.

// Risk-based groups (top = safest). The generated .env.example is ordered by
// group, with a STOP banner after the first one. `gen-env-example.js` walks
// these; each SECTION below names the group it belongs to.
//   start    → safe to edit; the few values most setups actually touch.
//   features → optional capabilities, off/at-default until enabled. Normally
//              toggled in the in-app Settings panel (DB); listed for headless use.
//   external → credentials/endpoints for third-party services.
//   core     → bootstrap + security plumbing read before the DB opens; MUST
//              live in .env, and wrong values can stop the app or expose it.
export const GROUPS = [
  { id: "start", title: "1 · START HERE — safe to edit", safe: true,
    blurb: "The few values most setups actually touch. Pick a provider and paste its key (or use the local llama.cpp engine), then choose a model and port." },
  { id: "features", title: "2 · OPTIONAL FEATURES",
    blurb: "Extra capabilities, all off or at their default until you turn them on. These are normally toggled in the app's Settings panel (saved to the database); they're listed here for headless / file-only setups. Per key, the newest change wins: edit a line here and it wins at the next start; save the key in Settings and the UI wins until the line changes again. Set APERIO_CONFIG_PRECEDENCE=env to lock every value set in the environment." },
  { id: "external", title: "3 · EXTERNAL INTEGRATIONS — keys & endpoints",
    blurb: "Credentials and connection details for third-party services. Leave blank to keep the integration off." },
  { id: "core", title: "4 · CORE / CRITICAL — bootstrap & security",
    blurb: "Read at startup before the database opens, so these MUST live in .env (the UI can't manage them). Wrong values can stop Aperio from starting or expose it on a network — change only with intent." },
];

// Section order = order they appear within their group in the generated file.
export const SECTIONS = [
  { id: "essentials", title: "ESSENTIALS", group: "start",
    blurb: "The few values most setups need to get started." },
  { id: "login", title: "LOGIN with an OIDC server (on / off)", group: "core",
    blurb: "One switch turns the login on or off. Read at startup, so these stay in .env." },
  { id: "database", title: "Database (bootstrap)", group: "core",
    blurb: "How and where Aperio stores its data. Read at startup before anything else, so these stay in .env." },
  { id: "postgres", title: "Postgres", group: "core",
    blurb: "Only used when DB_BACKEND=postgres (or Docker is detected)." },
  { id: "paths", title: "File path safety", group: "features",
    blurb: "Seed-only: these populate the allowed-folders list on first run, then it's edited in the UI and persisted in the DB. There is ONE list and it grants read AND write — Aperio has no read-only tier." },
  { id: "attachments", title: "Attachments", group: "features",
    blurb: "One size/count budget for every file a message can carry, shared by the web UI, the terminal client and the server. It also sizes the WebSocket frame cap, so an oversized file gets a stated refusal instead of a dropped connection." },
  { id: "shell", title: "Shell execution (run_shell tool)", group: "features",
    blurb: "Lets the model run a single allowlisted shell command inside the session workspace. NOT a sandbox — off by default." },
  { id: "models", title: "Capable local models", group: "features",
    blurb: "Local llama.cpp models are lean chat models by default; list trusted ones to grant them tools + memory." },
  { id: "toolsafety", title: "Tool-call safety", group: "features",
    blurb: "Tools treated as destructive get strict handling: malformed JSON arguments are never auto-repaired (a 'fixed' string could silently corrupt a file or row) and a failed call returns a plain error instead of a coercion hint. The built-in list (write_file, edit_file, db_execute, run_shell, …) can't be weakened; you can only extend it." },
  { id: "llamacpp", title: "llama.cpp (local) extras", group: "features",
    blurb: "Defaults shown — override only if your llama-server setup differs." },
  { id: "context", title: "Context budget (all chat providers)", group: "features",
    blurb: "How much chat history is sent with each model call. Below the trim mark nothing changes, so the prompt cache stays valid; at the mark the oldest whole turns go, down to the target. Token counts are estimates (characters / 3)." },
  { id: "thinking", title: "Extended thinking budgets", group: "features",
    blurb: "Tokens reserved for reasoning on providers that charge for it. 0 = off." },
  { id: "roundtable", title: "Round-table mode (two-agent cross-review)", group: "features",
    blurb: "Boots a second verifier agent that reviews/revises answers until both agree or the round cap." },
  { id: "wiki", title: "Wiki refresh provider", group: "features",
    blurb: "Regenerate stale wiki articles with a cheaper/local provider instead of the chat model." },
  { id: "vision", title: "Vision (reading images)", group: "features",
    blurb: "Which model reads images when the chat model cannot (DeepSeek, or a local model without vision). local = a llama.cpp vision model on this machine; cloud = any OpenAI-compatible API (Gemini, OpenAI, OpenRouter, Mistral, a remote llama-server…); off = no image reading. With cloud, every image goes to that provider." },
  { id: "embeddings", title: "Embeddings", group: "features",
    blurb: "transformers (local, no key) or voyage (cloud). EMBEDDING_DIMS must match the model — changing it needs a fresh DB." },
  { id: "github", title: "GitHub integration", group: "external",
    blurb: "Token + webhook secret for the issue-triage tools. Both can also be set in the app (Settings → GitHub triage)." },
  { id: "websearch", title: "Web search", group: "external",
    blurb: "Key for the web_search tool. Without a key, web_search reads DuckDuckGo's results page, which DuckDuckGo can block with a bot check." },
  { id: "graph", title: "Code & document graph", group: "features",
    blurb: "Symbol/reference index of the workspace + document index so the model can navigate code and docs." },
  { id: "dbtools", title: "Database tool (SQL connections)", group: "external",
    blurb: "Named connections the db_* tools can query (SQLite/Postgres/MySQL/SQL Server + the built-in 'aperio' store). Normally added in Settings → Database connections; the env var below is a headless seed." },
  { id: "agents", title: "Background agents (scheduled, chat-less jobs)", group: "features",
    blurb: "Master switch for the background-agent scheduler and how long run history is kept." },
  { id: "planning", title: "Agent planning loop (experimental)", group: "features",
    blurb: "Asks the model to lead multi-step turns with a machine-readable plan, then tracks drift between the plan and what actually ran." },
  { id: "privacy", title: "Privacy", group: "features",
    blurb: "How sensitive memories are handled when a cloud provider is active." },
  { id: "timeouts", title: "Request timeouts (advanced)", group: "features",
    blurb: "Milliseconds. Raise if big local models or slow networks time out." },
  { id: "logging", title: "Logging & diagnostics", group: "features", blurb: "" },
  { id: "server", title: "Server", group: "core", blurb: "" },
  { id: "network", title: "Network security", group: "core", blurb: "" },
  { id: "hosting", title: "Hosting hardening", group: "core", blurb: "" },
];

// Field reference:
//   key      env var name
//   section  one of SECTIONS[].id
//   type     select | number | boolean | text | list | secret | path
//   tier     0 (bootstrap/secret, .env only) | 1 (UI-editable, restart to apply)
//   default  built-in fallback when unset (the resolver's last resort)
//   example  illustrative value the generator writes (falls back to `default`)
//   options  allowed values for `select`
//   show     'set' → emit uncommented   | 'commented' (default) → emit `# KEY=…`
//            This is the shipped fresh-install profile in .env.example, so use
//            'set' deliberately even when an entry lives outside START HERE.
//   help     short comment block emitted above the line
//   liteDefault  value applied instead of `default` when APERIO_LITE=on and the
//                var is otherwise unset (see applyLiteDefaults below)
export const CONFIG = [
  // ── essentials ──────────────────────────────────────────────
  { key: "AI_PROVIDER", section: "essentials", type: "select", tier: 1, show: "set",
    default: "", example: "llamacpp", liteDefault: "llamacpp",
    options: ["anthropic", "deepseek", "gemini", "llamacpp", "claude-code", "codex"],
    help: "Which AI backend to use.\n• anthropic / deepseek / gemini → cloud; paste the matching API key below.\n• llamacpp → free, runs on your machine via a vendored llama-server (no key).\n• claude-code → uses your Claude Pro/Max subscription via the Agent SDK (requires the `claude` CLI logged in; do NOT also set ANTHROPIC_API_KEY).\n• codex → uses the Codex CLI (`codex login` or CODEX_API_KEY for exec automation)." },

  { key: "ANTHROPIC_API_KEY", section: "essentials", type: "secret", tier: 1, show: "commented",
    default: "", help: "Anthropic — console.anthropic.com" },
  { key: "ANTHROPIC_MODEL", section: "essentials", type: "text", tier: 1, show: "commented",
    default: "claude-haiku-4-5-20251001", help: "" },

  { key: "DEEPSEEK_API_KEY", section: "essentials", type: "secret", tier: 1, show: "commented",
    default: "", help: "DeepSeek — platform.deepseek.com" },
  { key: "DEEPSEEK_MODEL", section: "essentials", type: "text", tier: 1, show: "commented",
    default: "deepseek-v4-flash", help: "" },
  { key: "DEEPSEEK_CTX", section: "essentials", type: "number", tier: 1, show: "commented",
    default: "128000", example: "256000",
    help: "Context window (tokens) for DeepSeek: how much of a chat Aperio sends before it drops the oldest turns. From 16384 to 1000000; any other number uses the default. A bigger window remembers more of a long chat and costs more per message. Restart to apply." },

  { key: "GEMINI_API_KEY", section: "essentials", type: "secret", tier: 1, show: "commented",
    default: "", help: "Google Gemini — aistudio.google.com" },
  { key: "GEMINI_MODEL", section: "essentials", type: "text", tier: 1, show: "commented",
    default: "gemini-2.0-flash", help: "" },

  { key: "OPENAI_API_KEY", section: "essentials", type: "secret", tier: 1, show: "commented",
    default: "", help: "OpenAI key (only if you wire an OpenAI-compatible provider)." },
  { key: "CODEX_MODEL", section: "essentials", type: "text", tier: 1, show: "commented",
    default: "gpt-5.5", help: "Codex model when AI_PROVIDER=codex." },
  { key: "CODEX_API_KEY", section: "essentials", type: "secret", tier: 1, show: "commented",
    default: "", help: "Optional API-key auth for `codex exec`; otherwise Codex uses cached CLI auth. Use Codex only in a trusted workspace: agent-run code can inherit process credentials." },
  { key: "CODEX_SANDBOX", section: "essentials", type: "select", tier: 1, show: "commented",
    default: "workspace-write", options: ["read-only", "workspace-write", "danger-full-access"],
    help: "Codex sandbox when AI_PROVIDER=codex. Prefer workspace-write unless the host is externally isolated." },
  { key: "CODEX_APPROVAL_POLICY", section: "essentials", type: "select", tier: 1, show: "commented",
    default: "never", options: ["untrusted", "on-request", "never"],
    help: "Codex approval policy for non-interactive provider runs. `never` avoids stalled UI prompts; pair it with a sandbox. Aperio's required MCP server is explicitly approved separately." },
  { key: "CODEX_MCP_APPROVAL_MODE", section: "essentials", type: "select", tier: 1, show: "commented",
    default: "approve", options: ["auto", "prompt", "approve"],
    help: "Tool-approval mode for Aperio's MCP server inside Codex runs. `approve` marks this explicitly configured, required server as trusted (needed because approval_policy=never cannot answer an MCP prompt)." },
  { key: "CODEX_MCP_STARTUP_TIMEOUT_SEC", section: "essentials", type: "number", tier: 1, show: "commented",
    default: "20", help: "Seconds Codex waits for Aperio's MCP server to start before failing the run." },
  { key: "CODEX_MCP_TOOL_TIMEOUT_SEC", section: "essentials", type: "number", tier: 1, show: "commented",
    default: "300", help: "Per-tool-call timeout (seconds) for Aperio's MCP server inside Codex runs." },
  { key: "CODEX_IGNORE_RULES", section: "essentials", type: "boolean", tier: 1, show: "commented",
    default: "", example: "1",
    help: "Pass --ignore-rules to `codex exec` so repo rule files (AGENTS.md etc.) are skipped for provider runs." },
  { key: "CODEX_REASONING_SUMMARY", section: "essentials", type: "select", tier: 1, show: "commented",
    default: "auto", options: ["auto", "concise", "detailed", "none"],
    help: "Codex reasoning-summary verbosity. `auto`/`concise`/`detailed` make the CLI emit `reasoning` items that Aperio renders as the collapsed thinking bubble (same UI as every other provider); `none` disables it. Doesn't add API cost — it's a summary of tokens already billed as reasoning_output_tokens." },
  { key: "CODEX_TURN_MAX_TOOL_CALLS", section: "essentials", type: "number", tier: 1, show: "commented",
    default: "64", help: "Maximum distinct Codex tool/action items allowed in one turn. Live limit; set to 0 to disable it." },
  { key: "CODEX_TURN_MAX_STEPS", section: "essentials", type: "number", tier: 1, show: "commented",
    default: "128", help: "Maximum distinct Codex reasoning/tool/plan work items allowed in one turn. Live limit; set to 0 to disable it." },
  { key: "CODEX_TURN_TIMEOUT_MS", section: "essentials", type: "number", tier: 1, show: "commented",
    default: "1200000", help: "Maximum wall-clock milliseconds for one Codex turn. Live subprocess deadline; set to 0 to disable it." },
  { key: "CODEX_TURN_MAX_PROCESSED_TOKENS", section: "essentials", type: "number", tier: 1, show: "commented",
    default: "300000", help: "Observed ceiling for aggregate processed input tokens in one Codex turn. The current CLI reports usage only at turn completion, so this preserves the answer and warns instead of live-aborting. Set to 0 to disable it." },
  { key: "CLAUDE_CODE_OAUTH_TOKEN", section: "essentials", type: "secret", tier: 1, show: "commented",
    default: "", help: "Alternative to running `claude` interactively when AI_PROVIDER=claude-code." },
  { key: "APERIO_CLAUDE_CODE_CWD", section: "essentials", type: "path", tier: 1, show: "commented",
    default: "", help: "Working directory for the claude-code provider's CLI subprocess (AI_PROVIDER=claude-code). Left unset, the subprocess inherits the server process's own cwd — the repo root for a normal Aperio install, which is the intended behavior. Set only to sandbox that subprocess away from the real project tree (e.g. an isolated test harness)." },

  { key: "PORT", section: "essentials", type: "number", tier: 0, show: "set",
    default: "3000", example: "31337", help: "Port the web app runs on." },

  { key: "APERIO_LITE", section: "essentials", type: "boolean", tier: 1, show: "commented",
    default: "", example: "on",
    help: "Lite profile for non-technical users (the desktop launchers set it). When on: the non-coder starter memory set is seeded on first boot, unset values default to the local llama.cpp engine + SQLite with the document index on, the web UI hides developer surfaces (code graph, DB browser, agents, skills, deep config) behind an Advanced toggle in Settings. Off unless set to on (1, true or yes work too)." },

  { key: "APERIO_CONFIG_PRECEDENCE", section: "essentials", type: "select", tier: 0,
    show: "commented", default: "db", example: "env", options: ["db", "env"],
    help: "Who wins when a setting is in BOTH the Settings UI (DB) and the environment (.env, shell, Docker or k8s):\n• db (default) → per key, the newest change wins. Change a .env line (or an env var) and it wins at the next start; save the key in Settings and the UI wins until that env value changes again. Nothing is locked.\n• env → lock: every value set in the environment wins and is read-only in Settings. Keys not set in the environment stay editable.\nSet it in .env or the environment only. A value saved in the Settings database is ignored, with a warning at boot.\nAperio stores only a salted hash of each env value, never the value, to see what changed." },

  // ── database (bootstrap) ────────────────────────────────────
  { key: "DB_BACKEND", section: "database", type: "select", tier: 0, show: "commented",
    default: "sqlite", options: ["sqlite", "postgres"], liteDefault: "sqlite",
    help: "'postgres' (Docker required) | 'sqlite' (zero-config, default).\nDefault: auto-detect — Postgres if Docker is running, else SQLite.\nWith 'postgres', Aperio waits up to 30 seconds for the database and then stops with an error. It never uses SQLite instead." },
  { key: "SQLITE_PATH", section: "database", type: "path", tier: 0, show: "commented",
    default: "./.sqlite/aperio.db", help: "Where SQLite stores data (default shown). A relative path starts from the Aperio folder, or from APERIO_RUNTIME_ROOT when it is set, never from the folder Aperio was started in." },
  { key: "APERIO_DB_ENCRYPT", section: "database", type: "boolean", tier: 0, show: "commented",
    default: "", example: "1",
    help: "Encrypt the SQLite database file on disk with AES-256-GCM. Key lives in your OS keychain. Off by default; SQLite only." },

  // ── postgres ────────────────────────────────────────────────
  { key: "POSTGRES_HOST", section: "postgres", type: "text", tier: 0, show: "set", default: "localhost", help: "" },
  { key: "POSTGRES_PORT", section: "postgres", type: "number", tier: 0, show: "set", default: "5432", help: "" },
  { key: "POSTGRES_DB", section: "postgres", type: "text", tier: 0, show: "set", default: "aperio", help: "" },
  { key: "POSTGRES_USER", section: "postgres", type: "text", tier: 0, show: "set", default: "aperio", help: "" },
  { key: "POSTGRES_PASSWORD", section: "postgres", type: "secret", tier: 0, show: "set", default: "aperio_secret", help: "Change this!" },
  { key: "DATABASE_URL", section: "postgres", type: "secret", tier: 0, show: "set",
    default: "postgresql://aperio:aperio_secret@localhost:8008/aperio", help: "" },

  // ── paths ───────────────────────────────────────────────────
  { key: "APERIO_ALLOWED_PATHS", section: "paths", type: "list", tier: 0, show: "commented",
    default: "", example: "/abs/path/one,/abs/path/two",
    help: "Seed only, env-only. Comma-separated absolute paths that populate the allowed-folders list on first run; you add or remove folders in the UI after that, and every change is logged. There is ONE list and it grants BOTH read and write: the model may write, edit and delete anywhere under a folder you list here. Aperio has no read-only tier. Project dir + session scratch are always allowed." },
  { key: "APERIO_ALLOWED_PATHS_TO_READ", section: "paths", type: "list", tier: 0, deprecated: true, show: "commented",
    default: "", example: "/abs/path/one,/abs/path/two",
    help: "DEPRECATED alias for APERIO_ALLOWED_PATHS, kept so existing .env files keep working. It never granted read-only access — Aperio has a single allowed-folders list covering read and write alike, so anything listed here is merged into that one list. Use APERIO_ALLOWED_PATHS instead." },
  { key: "APERIO_ALLOWED_PATHS_TO_WRITE", section: "paths", type: "list", tier: 0, deprecated: true, show: "commented",
    default: "", example: "/abs/path/one",
    help: "DEPRECATED alias for APERIO_ALLOWED_PATHS, kept so existing .env files keep working. Merged into the same single list as the other two. Use APERIO_ALLOWED_PATHS instead." },

  // ── attachments ─────────────────────────────────────────────
  { key: "APERIO_ATTACHMENT_MAX_MB", section: "attachments", type: "number", tier: 1, show: "commented",
    default: 10, example: 10,
    help: "Largest single attachment, in megabytes, measured before base64 encoding. Enforced at every edge that can accept a file: the browser checks it before reading, the terminal checks it before reading, and the server refuses anything that slips past either. Raising it also raises the WebSocket frame cap, which is derived from this value and the count below." },
  { key: "APERIO_ATTACHMENT_MAX_COUNT", section: "attachments", type: "number", tier: 1, show: "commented",
    default: 5, example: 5,
    help: "How many attachments one message may carry. Files past this count are refused with a note rather than silently dropped." },

  // ── shell ───────────────────────────────────────────────────
  { key: "APERIO_ENABLE_SHELL", section: "shell", type: "select", tier: 1, show: "set",
    default: "auto", example: "auto", options: ["auto", "on", "off"], offValues: ["1", "0", "true", "false", "yes", "no"],
    help: "Gates the run_shell tool ONLY (allowlisted programs in the session workspace). auto: on when the OS sandbox (APERIO_SANDBOX) is active on this machine, and on in a container, where Aperio asks before each command; off otherwise. on: always on, also without the sandbox, where it runs programs as your user. off: never. It does NOT gate run_node_script or run_python_script: those always run, because the bundled pptx/docx/pdf skills generate documents by writing a script and running it; see SECURITY.md." },
  { key: "APERIO_SHELL_MAX_OUTPUT_BYTES", section: "shell", type: "number", tier: 1, show: "commented",
    default: "48000", help: "Max bytes of shell output captured before truncation." },
  { key: "APERIO_SANDBOX", section: "shell", type: "select", tier: 1, show: "commented",
    default: "auto", example: "auto", options: ["off", "auto", "on"],
    help: "Runs run_node_script, run_python_script and run_shell inside an OS sandbox (macOS sandbox-exec, Linux bubblewrap). Inside it a program reads only the allowed folders, the session workspace, Aperio's skills and system files; writes only the writable folders; never reads the home folder, Aperio's var/ data or secret files (.env, keys); and connects only to APERIO_SANDBOX_ALLOWED_DOMAINS. off: no sandbox. auto: on for macOS and Linux, off in a container (the container is the boundary) and on Windows; if the sandbox cannot start (for example Linux without bubblewrap and socat), Aperio asks before each script instead, as in a container. on: always; if the sandbox cannot start, nothing runs." },
  { key: "APERIO_SANDBOX_ALLOWED_DOMAINS", section: "shell", type: "list", tier: 1, show: "commented",
    default: "github.com", example: "github.com,pypi.org",
    help: "Comma-separated domains a sandboxed program may connect to. Every other host is blocked. Used only when APERIO_SANDBOX is on." },

  // ── local models ───────────────────────────────────────────
  { key: "APERIO_SMALL_WINDOW_TOKENS", section: "models", type: "number", tier: 1, show: "commented",
    default: "32768",
    help: "Context windows at or below this token count are treated as small: the per-turn tool set is capped so re-sent tool schemas don't crowd out the result and reasoning the model needs. Larger windows are never touched." },
  { key: "APERIO_SMALL_WINDOW_MAX_TOOLS", section: "models", type: "number", tier: 1, show: "commented",
    default: "10",
    help: "Maximum tools attached per turn on a small-window model (see APERIO_SMALL_WINDOW_TOKENS). The recall floor and the turn's intent tools are kept first." },

  // ── tool-call safety ────────────────────────────────────────
  { key: "APERIO_EXTRA_DESTRUCTIVE_TOOLS", section: "toolsafety", type: "list", tier: 1, show: "commented",
    default: "", example: "my_custom_writer,my_db_mutator",
    help: "Comma-separated EXTRA tool names to treat as destructive, added to the built-in set. Use for your own / MCP tools that mutate state. Built-ins can't be removed — this only adds stricter handling." },
  { key: "APERIO_TOOL_RESULT_OFFLOAD_TOKENS", section: "toolsafety", type: "number", tier: 1, show: "commented",
    default: "20000",
    help: "Store a complete tool result outside model context when it exceeds this token count. Aperio lowers the effective threshold to 25% of the active model context window. 0 disables the token threshold; the byte threshold still applies." },
  { key: "APERIO_TOOL_RESULT_OFFLOAD_BYTES", section: "toolsafety", type: "number", tier: 1, show: "commented",
    default: "80000",
    help: "Store a complete tool result outside model context when its redacted UTF-8 content exceeds this byte count. 0 disables the byte threshold; the token threshold still applies. Stored session artifacts follow SESSION_RETENTION_DAYS; background-run artifacts follow AGENT_RUN_RETENTION_DAYS." },
  { key: "APERIO_TURN_MAX_TOOL_STEPS", section: "toolsafety", type: "number", tier: 1, show: "commented",
    default: "10",
    help: "Maximum tool-calling passes allowed in one reply for the built-in provider loops (llama.cpp, DeepSeek, Anthropic, Gemini) and for Claude Code. At the limit the tools are withdrawn for one pass and the model must answer, which guarantees the turn ends (Claude Code stops there and asks you to write: continue) — the repeated-call breaker only catches the SAME call issued over and over, not a model alternating between different tools. Nothing else bounds a turn's total length, so this is the only stop. 10 leaves room for multi-step work such as making a document (load the skill, write a script, run it, fix it, run it again). Lower it to stop a lost model sooner; set to 0 to disable. (Codex has its own equivalent: CODEX_TURN_MAX_TOOL_CALLS.)" },

  // ── llama.cpp extras ────────────────────────────────────────
  { key: "LLAMACPP_PORT", section: "llamacpp", type: "number", tier: 1, show: "commented",
    default: "8080", help: "Port the vendored llama-server listens on (127.0.0.1 only)." },
  { key: "LLAMACPP_VENDOR_DIR", section: "llamacpp", type: "path", tier: 0, show: "commented",
    default: "vendor/llamacpp",
    help: "Private directory containing Aperio's pinned llama-server binary. Docker points this into its persistent runtime volume; normal installs keep it inside the app folder." },
  { key: "APERIO_RUNTIME_ROOT", section: "llamacpp", type: "path", tier: 0, show: "commented",
    default: "", example: "/srv/aperio-state",
    help: "Folder that holds Aperio's runtime var/ data (sessions, logs, handoffs, roundtables, artifacts, redaction maps). Empty = the folder Aperio starts in. The test runner points it at a temp folder so tests never write to the real var/. Read at module-load time." },
  { key: "APERIO_LLAMACPP_RUNTIME_DIR", section: "llamacpp", type: "path", tier: 0, show: "commented",
    default: "", example: "/srv/aperio-state/var/llamacpp",
    help: "Folder for the llama.cpp presets, state and logs. Empty = var/llamacpp under APERIO_RUNTIME_ROOT (the folder Aperio starts in when that is empty too). Set it only to move these files somewhere else. Read at module-load time." },
  { key: "LLAMACPP_BASE_URL", section: "llamacpp", type: "text", tier: 1, show: "commented",
    default: "http://127.0.0.1:8080", help: "llama-server chat API base URL." },
  { key: "LLAMACPP_MODEL", section: "llamacpp", type: "text", tier: 1, show: "set",
    default: "unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL",
    help: "Hugging Face repo[:quant] for the main model (llama-server -hf format). Becomes the hf-repo of the router's `aperio-main` preset entry; requests send that stable alias as the `model` field (not the raw repo id, which would load a second, full-context copy)." },
  { key: "APERIO_MODEL_FACTS_OVERRIDES", section: "llamacpp", type: "text", tier: 1, show: "commented",
    default: "",
    help: "JSON object keyed by HF repo path (with optional :quant suffix) overriding both cached GGUF inspection and the curated model_facts database catalog. Each value has { sizeGB, maxContext, kvBytesPerToken, architecture?, activeParams?, diskBackedGB?, mtpHead? }. Resolution order: configured override → cached GGUF → model_facts catalog → conservative generic facts." },
  { key: "LLAMACPP_CTX", section: "llamacpp", type: "number", tier: 1, show: "commented",
    default: "32768",
    help: "Context window (tokens) the app assumes for its trim/cap math. Successor of OLLAMA_NUM_CTX. The real KV cache is sized by LLAMACPP_SERVE_CTX (the model's --ctx-size in the router preset); Aperio passes this through when it starts llama-server for you." },
  { key: "LLAMACPP_SERVE_CTX", section: "llamacpp", type: "number", tier: 1, show: "commented",
    default: "32768",
    help: "Successor of OLLAMA_CONTEXT_LENGTH. Server-side KV cache size (--ctx-size) for the main model in the router preset." },
  { key: "LLAMA_CACHE", section: "llamacpp", type: "path", tier: 1, show: "commented",
    default: "", example: "~/.cache/huggingface/hub",
    help: "Override where llama-server caches downloaded GGUF weights. Leave unset to use the standard Hugging Face hub cache (HF_HUB_CACHE, else $HF_HOME/hub, else ~/.cache/huggingface/hub) — the same location llama-cli and every other HF tool use, so models you already have are reused instead of re-downloaded into the app folder. Set a path only to force a non-standard location." },
  { key: "LLAMACPP_CHECK_UPDATES", section: "llamacpp", type: "select", tier: 1, show: "set",
    default: "on", example: "on", options: ["on", "off"],
    help: "on (default): each time a model loads, llama-server asks Hugging Face for a newer file of the same model and downloads it (this can be several GB). With no internet it uses the file on this machine. off: when every model is already downloaded, llama-server starts with --offline and never looks for newer files. A model that is not downloaded yet is always downloaded." },
  { key: "LLAMACPP_THREADS", section: "llamacpp", type: "number", tier: 1, show: "commented",
    default: "", example: "3",
    help: "CPU threads llama-server uses for generation and prompt processing (written as `threads` into the router preset). Unset = llama.cpp picks from the core count it sees, which inside a CPU-limited container is the host's full core count, not the limit — set it to match a container/pod CPU limit (e.g. 3 on a Raspberry Pi with a 3-core cap) so threads do not contend for a smaller quota. Positive whole numbers only; anything else is ignored. Restart to apply." },
  { key: "LLAMACPP_THINKING", section: "llamacpp", type: "select", tier: 1, show: "commented",
    default: "on", options: ["on", "off"],
    help: "on (default): reasoning models think before they answer. off: every llama.cpp request asks the chat template to skip thinking (chat_template_kwargs.enable_thinking = false) — shorter turns and less CPU, at some cost on hard questions. The \"Model thinks\" switch in the web UI sets this for all chats, at once. \"Show thinking\" only shows or hides the text." },
  { key: "LLAMACPP_MTP", section: "llamacpp", type: "select", tier: 1, show: "commented",
    default: "auto", options: ["auto", "off"],
    help: "auto (default): when the cached model has a multi-token prediction (MTP) head, or an mtp-*.gguf drafter file next to it, llama-server drafts a few tokens ahead and the model checks them. Code comes out faster and normal text stays about the same speed. off: never draft. Skipped when the installed llama-server is too old to know it. A model downloaded on this start gets it on the next start." },
  { key: "APERIO_LOCAL_PERF_PROFILE", section: "llamacpp", type: "select", tier: 1, show: "commented",
    default: "balanced", options: ["balanced", "fast-low-vram", "long-context", "quality"],
    help: "Hardware/perf preset for the local llama.cpp engine. balanced (default) = current sizing, unchanged. fast-low-vram = lower context ceiling, quantized KV cache (-ctk/-ctv q8_0), flash attention, a MoE-preferred model pick, MoE expert layers offloaded to CPU (--n-cpu-moe), and only one resident model at a time (--models-max 1) — the biggest speed win on tight VRAM. long-context = raised context ceiling and a larger share of RAM committed to the KV cache; trades throughput for a bigger window — expect noticeably slower tokens/sec. quality = the biggest model your RAM allows, accepting slower tokens/sec." },

  // ── thinking ────────────────────────────────────────────────
  { key: "GEMINI_THINKING_BUDGET", section: "thinking", type: "number", tier: 1, show: "commented",
    default: "0", help: "Tokens reserved for reasoning. 0 = off. Range when on: 512–24576." },
  { key: "ANTHROPIC_THINKING_BUDGET", section: "thinking", type: "number", tier: 1, show: "commented",
    default: "0", help: "Tokens reserved for Claude's extended thinking. 0 = off (default — thinking tokens are billed output). Range when on: 1024–24576. Reasoning streams as a collapsed bubble like every other provider." },

  // ── roundtable ──────────────────────────────────────────────
  { key: "ROUNDTABLE_AGENTS", section: "roundtable", type: "text", tier: 1, show: "commented",
    default: "", example: "anthropic:claude-haiku-4-5-20251001,deepseek:deepseek-chat",
    help: "<provider>:<model>,<provider>:<model> — first = answerer, second = reviewer." },
  { key: "ROUNDTABLE_CHARACTERS", section: "roundtable", type: "text", tier: 1, show: "commented",
    default: "", example: "software-architect,code-reviewer",
    help: "Domain characters layered on each agent's role. \"charA,charB\" — first → answerer, second → reviewer.\nE.g. security audit: software-architect,security-engineer." },
  { key: "ROUNDTABLE_MAX_ROUNDS", section: "roundtable", type: "number", tier: 1, show: "commented",
    default: "3", help: "Max review/revise rounds before giving up on agreement." },

  // ── wiki ────────────────────────────────────────────────────
  { key: "WIKI_REFRESH_PROVIDER", section: "wiki", type: "text", tier: 1, show: "set",
    default: "", example: "llamacpp:unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL",
    help: "<provider>:<model> to regenerate stale wiki articles with instead of the chat model. Unset disables (serves the stale body)." },
  { key: "WIKI_REFRESH_AUTOSTART_LLAMACPP", section: "wiki", type: "boolean", tier: 1, show: "set",
    default: "true", help: "Only honored for llamacpp: start the vendored llama-server on first refresh if down." },

  // ── embeddings ──────────────────────────────────────────────
  { key: "EMBEDDING_PROVIDER", section: "embeddings", type: "select", tier: 1, show: "commented",
    default: "transformers", options: ["transformers", "voyage"], offValues: ["none", "off", "disabled"],
    help: "transformers (default, fully local, no key) | voyage (cloud) | none (embeddings off; recall uses full-text only). transformers downloads mxbai-embed-large-v1 on first run." },
  { key: "EMBEDDING_DIMS", section: "embeddings", type: "number", tier: 1, show: "commented",
    default: "1024", help: "Vector size. Must match your embedding model; changing it requires a fresh database." },
  { key: "VOYAGE_API_KEY", section: "embeddings", type: "secret", tier: 1, show: "commented",
    default: "", example: "pa-xxxxx-xxxx", help: "Voyage key — dash.voyageai.com (50M tokens/month free). Only needed when EMBEDDING_PROVIDER=voyage." },
  { key: "VOYAGE_MODEL", section: "embeddings", type: "text", tier: 1, show: "commented",
    default: "voyage-3", help: "Voyage embedding model (used when EMBEDDING_PROVIDER=voyage)." },
  { key: "TRANSFORMERS_CACHE", section: "embeddings", type: "path", tier: 1, show: "commented",
    default: "~/.cache/aperio/transformers", help: "Local model cache directory for the transformers embedder." },
  { key: "APERIO_REMEMBER_DUP_SCORE", section: "embeddings", type: "number", tier: 1, show: "commented",
    default: "0.85", help: "Duplicate bar for remember (cosine similarity, 0–1). When a new memory scores at or above this against a saved one, nothing is saved and the saved id comes back with duplicate: true. Lower = more saves treated as duplicates. Measured on mxbai-embed-large-v1 with the stored text shape (title. content): real duplicates 0.88–0.93, highest new fact 0.81. Recalibrate for other embedders." },
  { key: "APERIO_AUTO_RECALL", section: "embeddings", type: "boolean", tier: 1, show: "commented",
    default: "on", help: "Code recall: before each turn, search memory with the user's words and add the best matches to the user turn (never the system prompt, so the prompt cache stays valid). The model still has the recall tool. Each memory is added once per conversation. On a cloud provider the same privacy tiers apply as for the recall tool. off to disable." },
  { key: "APERIO_RECALL_TOP_K", section: "embeddings", type: "number", tier: 1, show: "commented",
    default: "5", help: "Code recall: the most memories added to one turn." },
  { key: "APERIO_RECALL_MIN_SCORE", section: "embeddings", type: "number", tier: 1, show: "commented",
    default: "0.50", help: "Code recall: lowest cosine similarity (0–1) a memory needs to be added. Measured on mxbai-embed-large-v1: 0.50 kept 24/24 relevant memories and let in 1 of 12 off-topic prompts. Recalibrate for other embedders." },
  { key: "APERIO_RECALL_TOKEN_BUDGET", section: "embeddings", type: "number", tier: 1, show: "commented",
    default: "800", help: "Code recall: the most tokens (chars / 3) the memory block may add to one turn. The best match comes first; a memory that does not fit is left out." },

  // ── github ──────────────────────────────────────────────────
  { key: "GITHUB_TOKEN", section: "github", type: "secret", tier: 1, show: "commented",
    default: "", example: "ghp_xxxxxxxxxxxxxxxxxxxx",
    help: "Personal access token for the github tools. Read needs no token for public repos; write (create/update issue) requires a `repo`-scoped token. github.com/settings/tokens. Setting this also lets run_shell's git push/clone/pull/fetch (when APERIO_ENABLE_SHELL=1) target a bare https://github.com/<owner>/<repo>.git URL, authenticated automatically — never pass credentials in the URL yourself. Named remotes (origin), ssh URLs, and any non-github.com host remain blocked." },
  { key: "GITHUB_WEBHOOK_SECRET", section: "github", type: "secret", tier: 1, show: "commented",
    default: "",
    help: "Shared secret for the issue-triage webhook (POST /api/github/webhook). When set, deliveries are HMAC-verified; unset, the route refuses all requests (503). The daily triage job also polls, so the webhook is optional." },

  { key: "TAVILY_API_KEY", section: "websearch", type: "secret", tier: 1, show: "commented",
    default: "", example: "tvly-xxxxxxxxxxxxxxxx",
    help: "Tavily key for the web_search tool — tavily.com (free plan: 1,000 searches a month, no card). When set, web_search asks Tavily and only the search words leave the machine. Unset, web_search reads DuckDuckGo instead." },

  // ── code & document graph ───────────────────────────────────
  { key: "APERIO_CODEGRAPH", section: "graph", type: "boolean", tier: 1, show: "set",
    default: "", example: "on", help: "Build a symbol/reference index of the workspace. Off unless set to on (1, true or yes work too)." },
  { key: "APERIO_DOCGRAPH", section: "graph", type: "boolean", tier: 1, show: "set",
    default: "", example: "on", liteDefault: "on",
    help: "Build a document index (MD/TXT/HTML/PDF/DOCX/XLSX/PPTX/EML). Off unless set to on (1, true or yes work too) (the lite profile turns it on by default)." },
  { key: "DOCGRAPH_CHUNK_TOKENS", section: "graph", type: "number", tier: 1, show: "commented",
    default: "512", help: "Target chunk size (tokens) for document indexing." },
  { key: "DOCGRAPH_CHUNK_OVERLAP", section: "graph", type: "number", tier: 1, show: "commented",
    default: "64", help: "Token overlap between adjacent document chunks. Never more than a quarter of the chunk size: a larger value is cut to that." },
  { key: "DOCGRAPH_XLSX_MAX_ROWS", section: "graph", type: "number", tier: 1, show: "commented",
    default: "2000", help: "Max rows read per spreadsheet during document indexing." },
  { key: "DOCGRAPH_REF_PATTERNS", section: "graph", type: "list", tier: 1, show: "commented",
    default: "", example: "\\bACME-\\d+\\b",
    help: "Extra regex patterns (comma-separated) for cross-reference extraction, e.g. ticket IDs." },
  { key: "DOCGRAPH_AUTO_MEMORY", section: "graph", type: "boolean", tier: 1, show: "commented",
    default: "", example: "on",
    help: "Auto-promote high-confidence docgraph facts (amount_due/grand_total + due_date/invoice_date/service_period) into the memory store for trend-question recall. Off unless set to on (1, true or yes work too)." },

  // ── database tool (SQL connections) ─────────────────────────
  { key: "DB_CONNECTIONS", section: "dbtools", type: "secret", tier: 1, show: "commented",
    default: "", example: '[{"name":"shop","engine":"postgres","host":"localhost","port":5432,"database":"shop","user":"ro","password":"secret","readOnly":true}]',
    help: "Advanced/headless seed: a JSON array of database connections for the db_* tools. Normally you add these in Settings → Database connections (passwords are encrypted at rest there). Connections saved in the UI take precedence over names listed here. The built-in 'aperio' connection (your own store, read-only) always exists and is not listed here." },

  // ── background agents ───────────────────────────────────────
  { key: "APERIO_AGENT_JOBS", section: "agents", type: "boolean", tier: 1, show: "commented",
    default: "off", example: "on",
    help: "Master switch for the background-agent scheduler. 'on' runs the enabled jobs (stored in the database, managed in the Agents panel) on their interval. Off by default — nothing fires." },
  { key: "AGENT_RUN_RETENTION_DAYS", section: "agents", type: "number", tier: 1, show: "commented",
    default: "0", example: "30",
    help: "Days of background-agent run history to keep (GC'd daily). Unset or 0 keeps it forever; runs are also deletable in the UI." },

  // ── agent planning loop (WS1, agent-harness-epic) ─────────────
  { key: "APERIO_AGENT_PLANNING", section: "planning", type: "boolean", tier: 1, show: "commented",
    default: "", example: "on",
    help: "Ask the model to lead multi-step turns with a JSON plan, then track drift between the plan and what actually ran (plan_created/plan_step/plan_drift events). Fail-safe: no plan, or an invalid one, and the turn proceeds exactly as it does with this off. Off unless set to on (1, true or yes work too)." },

  // ── timeouts ────────────────────────────────────────────────
  { key: "CONTEXT_TRIM_AT_PCT", section: "context", type: "number", tier: 1, show: "commented",
    default: "85", help: "Make room in the chat when the context reaches this percent of the whole context window (the same number as the header meter), or earlier when the next request does not fit. The model summarizes the oldest turns, and they stay available for lookup. When the summary fails, they are trimmed. 1-100." },
  { key: "CONTEXT_TRIM_TO_PCT", section: "context", type: "number", tier: 1, show: "commented",
    default: "60", help: "Making room takes out the oldest whole turns until the history is at or below this percent of the usable window (the context window minus the system prompt, the tools and CONTEXT_OUTPUT_RESERVE). Keep it well below CONTEXT_TRIM_AT_PCT: few, big cuts keep the prompt cache. The current turn is never dropped. 1-100." },
  { key: "CONTEXT_OUTPUT_RESERVE", section: "context", type: "number", tier: 1, show: "commented",
    default: "2048", help: "Least number of tokens kept free in the context window for the model's answer. This is a minimum, not a limit: an answer can be longer when the window has room. History never gets less room than this, even when the system prompt and tools alone fill the window." },
  { key: "CONTEXT_TOOL_RESULT_PCT", section: "context", type: "number", tier: 1, show: "commented",
    default: "25", help: "A tool result bigger than this percent of the usable window is cut to its head and tail once, when it is first sent, and stays that way. 1-100." },
  { key: "CONTEXT_RAG_MAX_PAIRS", section: "context", type: "number", tier: 1, show: "commented",
    default: "200", help: "Most earlier turns (a question and its answer) that one chat keeps for lookup after they leave the context window. When full, the oldest turn goes out." },
  { key: "DEEPSEEK_FETCH_TIMEOUT_MS", section: "timeouts", type: "number", tier: 1, show: "commented",
    default: "300000", help: "DeepSeek API request timeout." },
  { key: "LLAMACPP_FETCH_TIMEOUT_MS", section: "timeouts", type: "number", tier: 1, show: "commented",
    default: "300000", help: "llama.cpp generate request timeout." },
  { key: "LLAMACPP_STREAM_IDLE_TIMEOUT_MS", section: "timeouts", type: "number", tier: 1, show: "commented",
    default: "120000", help: "Max time with zero bytes from a llama.cpp/Ollama streaming response before the turn is ended as stalled. Per-read, not per-turn — a long prefill still sends an SSE keep-alive ping well under this, so it does not fire during legitimate long generations." },
  { key: "LLAMACPP_THINKING_TIMEOUT_MS", section: "timeouts", type: "number", tier: 1, show: "commented",
    default: "180000", help: "Max time a turn may spend emitting reasoning tokens with no answer and no tool call before the stream is cut off and retried with thinking suppressed. Only counts time while reasoning keeps growing and the answer stays empty, so a turn that is actually producing output is never cut off." },
  { key: "LLAMACPP_HEALTH_TIMEOUT_MS", section: "timeouts", type: "number", tier: 1, show: "commented",
    default: "3000", help: "llama.cpp up/down health-check timeout." },
  { key: "LLAMACPP_VLM_TIMEOUT_MS", section: "timeouts", type: "number", tier: 1, show: "commented",
    default: "300000", help: "Timeout for the local VLM image-analysis bridge (the local vision model — see LLAMACPP_MODEL)." },
  { key: "LLAMACPP_VLM_IDLE_UNLOAD_MS", section: "timeouts", type: "number", tier: 1, show: "commented",
    default: "600000", help: "On a cloud text-only provider (e.g. DeepSeek), the local vision model is started on demand for image turns and otherwise sits idle holding RAM. It is stopped after this many ms with no further vision turn, then restarted on demand again next time. Never applies to LLAMACPP_MODEL itself — only to this on-demand bridge instance." },
  { key: "VISION_PROVIDER", section: "vision", type: "select", tier: 1, show: "commented",
    default: "local", options: ["local", "cloud", "off"],
    help: "local → start the local llama.cpp vision model on demand (needs several GB of RAM and a download).\ncloud → send images to VISION_BASE_URL with VISION_MODEL.\noff → never read images; answer fast that no vision model is set. Use it on a small server such as a Raspberry Pi with no cloud vision." },
  { key: "VISION_BASE_URL", section: "vision", type: "text", tier: 1, show: "commented",
    default: "", example: "https://generativelanguage.googleapis.com/v1beta/openai",
    help: "OpenAI-compatible base URL, without /chat/completions. Examples: https://api.openai.com/v1, https://openrouter.ai/api/v1, https://generativelanguage.googleapis.com/v1beta/openai. Only for VISION_PROVIDER=cloud." },
  { key: "VISION_API_KEY", section: "vision", type: "secret", tier: 1, show: "commented",
    default: "", help: "API key for VISION_BASE_URL, sent as a Bearer token. Leave empty for a server with no key." },
  { key: "VISION_MODEL", section: "vision", type: "text", tier: 1, show: "commented",
    default: "", example: "gemini-2.5-flash",
    help: "A model at VISION_BASE_URL that reads images, e.g. gemini-2.5-flash, gpt-4.1-mini, or an OpenRouter id. Only for VISION_PROVIDER=cloud." },
  { key: "CODEX_COMPLETION_TIMEOUT_MS", section: "timeouts", type: "number", tier: 1, show: "commented",
    default: "120000", help: "Timeout for one-shot `codex exec` completions (read-only helper calls, not the chat loop)." },

  // ── logging ─────────────────────────────────────────────────
  { key: "APERIO_LOG_RETENTION", section: "logging", type: "text", tier: 1, show: "commented",
    default: "30d", help: "How long to keep rotated log files (e.g. 7d, 30d, 14d)." },
  { key: "LLAMACPP_LOG_RETENTION_DAYS", section: "logging", type: "number", tier: 1, show: "commented",
    default: "1", help: "Days to keep per-session llama-server debug logs (var/llamacpp/<session-id>.log). Pruned daily; minimum 1." },
  { key: "DEBUG", section: "logging", type: "boolean", tier: 1, show: "commented",
    default: "", example: "1", help: "Surface subprocess stderr that is hidden by default." },
  { key: "APERIO_NO_LLAMA_LOG", section: "logging", type: "boolean", tier: 1, show: "commented",
    default: "", example: "1", help: "Suppress the shared llama-server log file. Session-scoped logs are still controlled by the retention setting." },
  { key: "APERIO_LOG_CACHE_FINGERPRINT", section: "logging", type: "boolean", tier: 1, show: "commented",
    default: "", example: "on",
    help: "Diagnostic flag from the llamacpp-multiturn-latency investigation: logs a per-request KV-cache fingerprint (system/tools hash plus a per-message hash+length list) to check whether the outgoing prompt was byte-identical request to request. on to enable; off by default." },

  // ── server ──────────────────────────────────────────────────
  { key: "HOST", section: "server", type: "text", tier: 0, show: "commented",
    default: "127.0.0.1", example: "0.0.0.0",
    help: "Default 127.0.0.1 (loopback only — safe). Set 0.0.0.0 for LAN access only if you understand the risks." },
  { key: "IDLE_SHUTDOWN", section: "server", type: "select", tier: 1, show: "set",
    default: "off", example: "off", options: ["auto", "on", "off"],
    help: "Idle auto-shutdown after the last browser tab closes. 'auto' = on only for the local llama.cpp provider; 'on' = always (the lite desktop launchers set this so a windowless/hidden server still self-stops on any provider); 'off' = never (for always-on server deployments). Defaults to 'off'. #454's mid-generation kill is fixed (an active turn now defers the shutdown), but a browser tab left in the background with no turn running still has its heartbeat throttled, so an idle tab can be shut down out from under a returning user — opt in deliberately." },
  { key: "IDLE_TIMEOUT_SECONDS", section: "server", type: "number", tier: 1, show: "commented",
    default: "180", help: "Server + llama.cpp engine shut down this many seconds after the last tab closes." },
  { key: "HEARTBEAT_INTERVAL_SECONDS", section: "server", type: "number", tier: 1, show: "commented",
    default: "60", help: "How often the browser pings to say a tab is still open. Keep it well under IDLE_TIMEOUT (≤ 1/3) so a throttled or dropped ping doesn't cause a false shutdown." },
  { key: "SESSION_RETENTION_DAYS", section: "server", type: "number", tier: 1, show: "commented",
    default: "90", help: "Days to keep chats, with their files and saved tool results. Older chats are deleted. Pinned chats stay." },
  { key: "APERIO_IDENTITY_FILE", section: "server", type: "text", tier: 1, show: "commented",
    default: "whoami.md", example: "research.md",
    help: "Which identity file Aperio puts at the start of the system prompt. Give the name of a .md file inside id/ or var/id/ (a subfolder is fine); a file in var/id/ wins over one with the same name in id/. If the file is missing or outside these folders, Aperio uses whoami.md and writes a warning to the log. Restart to apply." },
  { key: "DEFAULT_LOCALE", section: "server", type: "text", tier: 1, show: "commented",
    default: "en", example: "en",
    help: "Server-side fallback locale when no cookie or Accept-Language match is found. Must match a locale key in public/scripts/i18n.js LOCALE_META." },
  { key: "APERIO_UI_LANG", section: "server", type: "text", tier: 1, show: "commented",
    default: "", example: "en", help: "Language for the terminal UI. A saved CLI preference wins over this value." },
  { key: "APERIO_CLI_PREFS", section: "server", type: "path", tier: 1, show: "commented",
    default: "./var/cli-prefs.json", help: "Optional path for persisted terminal preferences such as the examples toggle." },

  // ── privacy ──────────────────────────────────────────────────
  { key: "APERIO_CLOUD_SENSITIVE_MODE", section: "privacy", type: "select", tier: 1, show: "commented",
    default: "withhold",
    options: ["withhold", "redact"],
    help: "How to handle tier-2 (sensitive) memories on cloud providers. 'withhold' (default) filters them out of recall results. 'redact' sends them with PII scrubbed. Tier-3 (private) is always withheld; tier-1 (normal) is always shared." },

  // ── login ──────────────────────────────────────────────────
  { key: "APERIO_REQUIRE_AUTH", section: "login", type: "boolean", tier: 0, show: "set",
    default: "off", example: "off",
    help: "THE LOGIN SWITCH. on = sign in first, with any OIDC login server (Keycloak, Entra ID, Auth0, Okta, Authentik, ...). off = no login. Restart Aperio after a change.\nWhen on, every line below must be set, or Aperio does not start. The examples below are for the local BaiGanio Keycloak in Docker." },
  { key: "APERIO_PUBLIC_URL", section: "login", type: "text", tier: 0, show: "commented",
    default: "", example: "http://localhost:31337",
    help: "The address you open in the browser, with the port. https:// only; http:// works only for localhost." },
  { key: "APERIO_OIDC_ISSUER", section: "login", type: "text", tier: 0, show: "commented",
    default: "", example: "http://localhost:8080/realms/baiganio-dev",
    help: "The login server: its OIDC issuer URL (for Keycloak, the realm URL).\nLocal Keycloak uses port 8080, and so does the local AI engine: also set LLAMACPP_PORT=8081 and LLAMACPP_BASE_URL=http://127.0.0.1:8081." },
  { key: "APERIO_OIDC_CLIENT_ID", section: "login", type: "text", tier: 0, show: "commented",
    default: "", example: "aperio-web",
    help: "Aperio's client ID on the login server. Its redirect URI there must be <APERIO_PUBLIC_URL>/auth/callback." },
  { key: "APERIO_OIDC_CLIENT_SECRET", section: "login", type: "secret", tier: 0, show: "commented",
    default: "", example: "aperio-web-secret",
    help: "Aperio's client secret on the login server. The example is the public secret of the local test Keycloak only." },
  { key: "APERIO_OIDC_ROLE", section: "login", type: "text", tier: 0, show: "commented",
    default: "aperio-user",
    help: "The role a person needs to open Aperio. Everyone who signs in shares one memory." },
  { key: "APERIO_OIDC_ROLE_CLAIM", section: "login", type: "text", tier: 0, show: "commented",
    default: "", example: "roles",
    help: "Where the login server puts the roles: a claim name or a dot path, read from the ID token and from an access token made for Aperio. Empty = Keycloak client roles (resource_access.<client ID>.roles).\nExamples: Entra ID roles, Okta groups, Auth0 https://your.app/roles, Keycloak realm roles realm_access.roles." },
  { key: "APERIO_OIDC_SCOPES", section: "login", type: "list", tier: 0, show: "commented",
    default: "", example: "groups",
    help: "Extra scopes Aperio asks the login server for, split by spaces or commas. Aperio always asks for openid too. Empty = only openid (right for Keycloak).\nOkta sends the groups claim only with the groups scope." },
  { key: "APERIO_OIDC_ALLOWED_EMAILS", section: "login", type: "list", tier: 0, show: "commented",
    default: "", example: "ana@gmail.com,bo@your-team.com",
    help: "For a login server that sends no roles, such as Google: these exact emails get in too, split by spaces or commas. An email counts only when the ID token marks it as checked (email_verified). Empty = no one gets in this way. When a list is set, Aperio also asks for the email scope. Restart to apply a change." },
  { key: "APERIO_OIDC_ALLOWED_DOMAINS", section: "login", type: "list", tier: 0, show: "commented",
    default: "", example: "your-team.com",
    help: "Google Workspace domains whose people get in too, compared with the hd claim in the ID token (never with the end of the email). Empty = no one gets in this way. Restart to apply a change." },
  { key: "APERIO_LOGIN_HOURS", section: "login", type: "number", tier: 0, show: "commented",
    default: "12",
    help: "Hours until a person must sign in again (at most 720)." },

  // ── network security ────────────────────────────────────────
  { key: "APERIO_ALLOWED_HOSTS", section: "network", type: "list", tier: 0, show: "commented",
    default: "", example: "aperio.lan,192.168.1.50",
    help: "Extra hostnames accepted by the Host-header / DNS-rebinding guard (comma-separated). Add these if you reach Aperio via a reverse proxy or LAN name." },
  { key: "APERIO_TRUSTED_PROXIES", section: "network", type: "list", tier: 0, show: "commented",
    default: "", example: "loopback,10.42.0.0/16",
    help: "Addresses of your own reverse proxies (IPs, CIDR ranges, or the names loopback, linklocal and uniquelocal, comma-separated). For calls from these addresses only, Aperio reads the visitor's address from X-Forwarded-For, so the request limits count each visitor alone. List only proxies that set or extend that header themselves. Empty = the header is ignored. Restart to apply a change." },
  { key: "APERIO_CSP", section: "network", type: "select", tier: 0, show: "commented",
    default: "on", options: ["on", "report", "off"],
    help: "Content-Security-Policy mode. 'on' enforces the browser policy (default), 'report' sends it as report-only during rollout, and 'off' disables CSP temporarily for troubleshooting." },
  { key: "APERIO_AUTH_TOKEN", section: "network", type: "secret", tier: 0, show: "commented",
    default: "",
    help: "Opt-in shared-secret auth. When set, every /api request and WebSocket must present it (Authorization: Bearer, X-Aperio-Token, or ?token=). Set a long random value before exposing Aperio on a network." },
  { key: "APERIO_CLOUD_MEMORY_WORKERS", section: "network", type: "boolean", tier: 1, show: "commented",
    default: "", example: "1",
    help: "By default the memory dedup worker runs only on a local provider. Set to 1 to run it with a cloud provider too. It compares stored vectors in the database and does not call the model." },
  { key: "APERIO_ALLOW_INTERNAL_FETCH", section: "network", type: "boolean", tier: 1, show: "commented",
    default: "", example: "1",
    help: "Allow the fetch_url tool to reach private/loopback addresses (SSRF guard off). Leave unset unless you specifically need it." },
  { key: "APERIO_EGRESS_ALLOWLIST", section: "network", type: "list", tier: 1, show: "commented",
    default: "", example: "api.github.com,example.com",
    help: "Restrict outbound fetches to these hosts (comma-separated). Unset = no allowlist restriction." },
  { key: "APERIO_PROVIDER_LOCAL", section: "network", type: "boolean", tier: 0, show: "commented",
    default: "", example: "1",
    help: "Advanced, only for an outside MCP host: 1 = the model of that host runs on this machine, so it may read private memories and the agent's own notes. Never set it for a cloud model. Aperio sets the right value for its own models." },
  { key: "APERIO_ALLOW_DEFAULT_DB_PASSWORD", section: "network", type: "boolean", tier: 0, show: "set",
    default: "", example: "1",
    help: "Advanced: bypass the startup refusal to run Postgres with the shipped default password. Do NOT set in production." },

  // ── hosting hardening ───────────────────────────────────────
  { key: "APERIO_TLS_CERT", section: "hosting", type: "path", tier: 0, show: "commented",
    default: "", example: "/path/to/cert.pem",
    help: "Opt-in TLS. Set BOTH cert + key (PEM) to serve HTTPS; leave both unset for plain HTTP on loopback. Aperio does not generate certs." },
  { key: "APERIO_TLS_KEY", section: "hosting", type: "path", tier: 0, show: "commented",
    default: "", example: "/path/to/key.pem", help: "TLS private key (PEM). See APERIO_TLS_CERT." },
  { key: "APERIO_SESSION_KEY", section: "hosting", type: "secret", tier: 0, show: "commented",
    default: "",
    help: "Opt-in at-rest session encryption (AES-256-GCM). When set, session transcripts and saved tool results are encrypted on disk; existing plaintext still loads." },
  { key: "APERIO_BROWSER", section: "hosting", type: "select", tier: 1, show: "set",
    default: "firefox", example: "default",
    options: ["firefox", "firefox-dev", "librewolf", "mullvad", "chrome", "chromium", "brave", "edge", "tor", "ddg", "default"],
    help: "Which browser to open the UI in on startup (a private/incognito window). Falls back to the OS default if not installed. Use 'default' to skip the private window." },
  { key: "APERIO_BROWSER_ISOLATED", section: "hosting", type: "boolean", tier: 1, show: "commented",
    default: "", example: "1",
    help: "Launch the chosen browser with a dedicated profile under var/browser-profiles/<browser>, isolating Aperio's cookies/storage/extensions. Ignored for tor/ddg." },
  { key: "APERIO_LOCALES_DIR", section: "hosting", type: "path", tier: 1, show: "commented",
    default: "./public/locales", help: "Override the directory containing terminal locale JSON files. Intended for relocations and custom bundles." },
];

export const RETIRED_KEYS = Object.freeze([
  "APERIO_TOOL_PIN_TURNS",
  "APERIO_SKILL_PIN_TURNS",
  "APERIO_SKILL_SEMANTIC",
  "APERIO_SKILL_SEMANTIC_FLOOR",
]);

// ── Settings-overlay classification (issue #252) ─────────────────────────────
// Three derived fields per entry, normalized below so no key can ship
// unclassified:
//   category    → which Settings-overlay category the var appears under
//   envTemplate → marked as a bootstrap/start entry in generated artifacts;
//                 all registry entries are still recorded in .env.example
//   advanced    → hidden behind the overlay's Simple↔Advanced toggle

export const UI_CATEGORIES = [
  { id: "provider", title: "Provider & Models" },
  { id: "memory",   title: "Memory & Privacy" },
  { id: "features", title: "Features" },
  { id: "network",  title: "Network & Security" },
  { id: "advanced", title: "Advanced" },
];

// Default category per section; tier-0 entries always land in "network"
// (bootstrap & hardening, shown read-only) regardless of section.
const SECTION_CATEGORY = {
  essentials: "provider", database: "network", postgres: "network",
  paths: "memory", attachments: "features", shell: "features", models: "provider",
  toolsafety: "advanced", llamacpp: "provider", thinking: "provider",
  roundtable: "features", wiki: "features", embeddings: "provider", vision: "provider",
  github: "features", websearch: "features", graph: "features", dbtools: "features",
  agents: "features", planning: "features", context: "advanced", timeouts: "advanced", logging: "advanced",
  server: "network", privacy: "memory", login: "network", network: "network", hosting: "network",
};

// Per-key exceptions to the section mapping.
const CATEGORY_OVERRIDES = {
  APERIO_LITE: "advanced",              // profile switch, not a provider knob
  SESSION_RETENTION_DAYS: "memory",
  APERIO_IDENTITY_FILE: "features",
  DEFAULT_LOCALE: "features",
  IDLE_SHUTDOWN: "advanced",
  IDLE_TIMEOUT_SECONDS: "advanced",
  HEARTBEAT_INTERVAL_SECONDS: "advanced",
  APERIO_BROWSER: "advanced",
  APERIO_BROWSER_ISOLATED: "advanced",
};

// Tier-1 keys emitted into .env.example besides the tier-0 set: the START-HERE
// block, so a headless user still sees where a provider key goes.
const ENV_TEMPLATE_EXTRA = new Set([
  "AI_PROVIDER",
  "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL",
  "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL",
  "GEMINI_API_KEY", "GEMINI_MODEL",
]);

// The Simple view of the Settings overlay: everything editable NOT listed here
// is `advanced` (new keys default to advanced — fail hidden, not fail noisy).
const SIMPLE_KEYS = new Set([
  "AI_PROVIDER",
  "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL",
  "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL",
  "GEMINI_API_KEY", "GEMINI_MODEL",
  "LLAMACPP_MODEL",
  "EMBEDDING_PROVIDER",
  "APERIO_CODEGRAPH", "APERIO_DOCGRAPH",
  "APERIO_ENABLE_SHELL",
  "APERIO_CLOUD_SENSITIVE_MODE",
  "SESSION_RETENTION_DAYS",
  "DEFAULT_LOCALE",
]);

{
  const known = new Set(CONFIG.map((e) => e.key));
  for (const k of [...Object.keys(CATEGORY_OVERRIDES), ...ENV_TEMPLATE_EXTRA, ...SIMPLE_KEYS]) {
    if (!known.has(k)) throw new Error(`config.js classification names unknown key ${k}`);
  }
  for (const e of CONFIG) {
    e.category = CATEGORY_OVERRIDES[e.key] ??
      (e.tier === 0 ? "network" : SECTION_CATEGORY[e.section]);
    if (!e.category) throw new Error(`config.js: no category for ${e.key} (section ${e.section})`);
    e.envTemplate = (e.tier === 0 && !e.deprecated) || ENV_TEMPLATE_EXTRA.has(e.key);
    // Tier-0 rows are read-only info, always visible — except the precedence
    // meta-switch, which is editable but firmly an advanced concern.
    e.advanced = (e.editable ?? e.tier === 1)
      ? !SIMPLE_KEYS.has(e.key) || e.tier === 0
      : false;
  }
}

// ── Lite profile (issue #186, Phases 3+5) ─────────────────────────────────────
// APERIO_LITE=on is a runtime profile, not a fork: same artifact, different
// defaults + a simplified UI. The launchers set it; a hand-edited .env can too.
export const ON_WORDS = new Set(["1", "true", "on", "yes"]);
export const OFF_WORDS = new Set(["0", "false", "off", "no"]);
export const isOn = (v) => ON_WORDS.has(String(v ?? "").trim().toLowerCase());

export function configDefault(key) {
  const entry = CONFIG.find(e => e.key === key);
  if (!entry) throw new Error(`Unknown config key ${key}: add it to lib/config.js`);
  return entry.default;
}

export function configNumber(key, { min = 0, max = Infinity } = {}) {
  const value = Number.parseFloat(process.env[key]);
  return value > 0 && value >= min && value <= max ? value : Number(configDefault(key));
}

export function configOn(key) {
  return isOn(process.env[key] ?? configDefault(key));
}

export function configText(key) {
  return String(process.env[key] ?? "").trim() || configDefault(key);
}

export const isLite = () => configOn("APERIO_LITE");

// Fill in each registry entry's `liteDefault` for vars still unset, so a bare
// APERIO_LITE=on behaves like the lite launchers without listing every var.
// Called in two stages matching the entry's tier:
//   tier 0 → before the store opens (DB_BACKEND must beat the Docker
//            auto-detect in db/index.js). Tier-0 vars are env-only, so this
//            can't shadow a DB value.
//   tier 1 → after applyConfigToEnv, so a value saved in the Settings UI (or
//            .env) still wins — these are true last-resort defaults.
// Returns the keys it set (for logging/tests).
export function applyLiteDefaults(tier) {
  if (!isLite()) return [];
  const applied = [];
  for (const e of CONFIG) {
    if (e.liteDefault == null || e.tier !== tier) continue;
    const cur = process.env[e.key];
    if (cur != null && String(cur).trim() !== "") continue;
    process.env[e.key] = e.liteDefault;
    applied.push(e.key);
  }
  return applied;
}
