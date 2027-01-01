# Aperio configuration reference

<!-- AUTO-GENERATED from lib/config.js — do not edit by hand. Run `npm run gen:env`. -->

Every variable Aperio reads, grouped as in the app. Most are managed in the
app's **Settings** and saved to the database; all of them also work as lines
in `.env`. Per key, the newest change wins: a `.env` line (or env var) changed since
the last start beats Settings, and a later Settings save beats the unchanged line.
Set `APERIO_CONFIG_PRECEDENCE=env` to lock every value set in the environment
(read-only in Settings). Tier-0 keys are read before the
database opens and therefore live in `.env` only.

## 1 · START HERE — safe to edit

The few values most setups actually touch. Pick a provider and paste its key (or use the local llama.cpp engine), then choose a model and port.

### ESSENTIALS

The few values most setups need to get started.

#### `AI_PROVIDER`

select · tier 1 (Settings UI, restart to apply) · default: *(unset)* · options: `anthropic | deepseek | gemini | llamacpp | claude-code | codex`

Which AI backend to use.
• anthropic / deepseek / gemini → cloud; paste the matching API key below.
• llamacpp → free, runs on your machine via a vendored llama-server (no key).
• claude-code → uses your Claude Pro/Max subscription via the Agent SDK (requires the `claude` CLI logged in; do NOT also set ANTHROPIC_API_KEY).
• codex → uses the Codex CLI (`codex login` or CODEX_API_KEY for exec automation).

#### `ANTHROPIC_API_KEY`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)*

Anthropic — console.anthropic.com

#### `ANTHROPIC_MODEL`

text · tier 1 (Settings UI, restart to apply) · default: `claude-haiku-4-5-20251001`

#### `DEEPSEEK_API_KEY`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)*

DeepSeek — platform.deepseek.com

#### `DEEPSEEK_MODEL`

text · tier 1 (Settings UI, restart to apply) · default: `deepseek-v4-flash`

#### `DEEPSEEK_CTX`

number · tier 1 (Settings UI, restart to apply) · default: `128000` · advanced

Context window (tokens) for DeepSeek: how much of a chat Aperio sends before it drops the oldest turns. From 16384 to 1000000; any other number uses the default. A bigger window remembers more of a long chat and costs more per message. Restart to apply.

#### `GEMINI_API_KEY`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)*

Google Gemini — aistudio.google.com

#### `GEMINI_MODEL`

text · tier 1 (Settings UI, restart to apply) · default: `gemini-2.0-flash`

#### `OPENAI_API_KEY`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

OpenAI key (only if you wire an OpenAI-compatible provider).

#### `CODEX_MODEL`

text · tier 1 (Settings UI, restart to apply) · default: `gpt-5.5` · advanced

Codex model when AI_PROVIDER=codex.

#### `CODEX_API_KEY`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Optional API-key auth for `codex exec`; otherwise Codex uses cached CLI auth. Use Codex only in a trusted workspace: agent-run code can inherit process credentials.

#### `CODEX_SANDBOX`

select · tier 1 (Settings UI, restart to apply) · default: `workspace-write` · options: `read-only | workspace-write | danger-full-access` · advanced

Codex sandbox when AI_PROVIDER=codex. Prefer workspace-write unless the host is externally isolated.

#### `CODEX_APPROVAL_POLICY`

select · tier 1 (Settings UI, restart to apply) · default: `never` · options: `untrusted | on-request | never` · advanced

Codex approval policy for non-interactive provider runs. `never` avoids stalled UI prompts; pair it with a sandbox. Aperio's required MCP server is explicitly approved separately.

#### `CODEX_MCP_APPROVAL_MODE`

select · tier 1 (Settings UI, restart to apply) · default: `approve` · options: `auto | prompt | approve` · advanced

Tool-approval mode for Aperio's MCP server inside Codex runs. `approve` marks this explicitly configured, required server as trusted (needed because approval_policy=never cannot answer an MCP prompt).

#### `CODEX_MCP_STARTUP_TIMEOUT_SEC`

number · tier 1 (Settings UI, restart to apply) · default: `20` · advanced

Seconds Codex waits for Aperio's MCP server to start before failing the run.

#### `CODEX_MCP_TOOL_TIMEOUT_SEC`

number · tier 1 (Settings UI, restart to apply) · default: `300` · advanced

Per-tool-call timeout (seconds) for Aperio's MCP server inside Codex runs.

#### `CODEX_IGNORE_RULES`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Pass --ignore-rules to `codex exec` so repo rule files (AGENTS.md etc.) are skipped for provider runs.

#### `CODEX_REASONING_SUMMARY`

select · tier 1 (Settings UI, restart to apply) · default: `auto` · options: `auto | concise | detailed | none` · advanced

Codex reasoning-summary verbosity. `auto`/`concise`/`detailed` make the CLI emit `reasoning` items that Aperio renders as the collapsed thinking bubble (same UI as every other provider); `none` disables it. Doesn't add API cost — it's a summary of tokens already billed as reasoning_output_tokens.

#### `CODEX_TURN_MAX_TOOL_CALLS`

number · tier 1 (Settings UI, restart to apply) · default: `64` · advanced

Maximum distinct Codex tool/action items allowed in one turn. Live limit; set to 0 to disable it.

#### `CODEX_TURN_MAX_STEPS`

number · tier 1 (Settings UI, restart to apply) · default: `128` · advanced

Maximum distinct Codex reasoning/tool/plan work items allowed in one turn. Live limit; set to 0 to disable it.

#### `CODEX_TURN_TIMEOUT_MS`

number · tier 1 (Settings UI, restart to apply) · default: `1200000` · advanced

Maximum wall-clock milliseconds for one Codex turn. Live subprocess deadline; set to 0 to disable it.

#### `CODEX_TURN_MAX_PROCESSED_TOKENS`

number · tier 1 (Settings UI, restart to apply) · default: `300000` · advanced

Observed ceiling for aggregate processed input tokens in one Codex turn. The current CLI reports usage only at turn completion, so this preserves the answer and warns instead of live-aborting. Set to 0 to disable it.

#### `CLAUDE_CODE_OAUTH_TOKEN`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Alternative to running `claude` interactively when AI_PROVIDER=claude-code.

#### `APERIO_CLAUDE_CODE_CWD`

path · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Working directory for the claude-code provider's CLI subprocess (AI_PROVIDER=claude-code). Left unset, the subprocess inherits the server process's own cwd — the repo root for a normal Aperio install, which is the intended behavior. Set only to sandbox that subprocess away from the real project tree (e.g. an isolated test harness).

#### `PORT`

number · tier 0 (bootstrap — .env only) · default: `3000`

Port the web app runs on.

#### `APERIO_LITE`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Lite profile for non-technical users (the desktop launchers set it). When on: the non-coder starter memory set is seeded on first boot, unset values default to the local llama.cpp engine + SQLite with the document index on, the web UI hides developer surfaces (code graph, DB browser, agents, skills, deep config) behind an Advanced toggle in Settings. Off unless set to on (1, true or yes work too).

#### `APERIO_CONFIG_PRECEDENCE`

select · tier 0 (bootstrap — .env only) · default: `db` · options: `db | env`

Who wins when a setting is in BOTH the Settings UI (DB) and the environment (.env, shell, Docker or k8s):
• db (default) → per key, the newest change wins. Change a .env line (or an env var) and it wins at the next start; save the key in Settings and the UI wins until that env value changes again. Nothing is locked.
• env → lock: every value set in the environment wins and is read-only in Settings. Keys not set in the environment stay editable.
Set it in .env or the environment only. A value saved in the Settings database is ignored, with a warning at boot.
Aperio stores only a salted hash of each env value, never the value, to see what changed.

## 2 · OPTIONAL FEATURES

Extra capabilities, all off or at their default until you turn them on. These are normally toggled in the app's Settings panel (saved to the database); they're listed here for headless / file-only setups. Per key, the newest change wins: edit a line here and it wins at the next start; save the key in Settings and the UI wins until the line changes again. Set APERIO_CONFIG_PRECEDENCE=env to lock every value set in the environment.

### File path safety

Seed-only: these populate the allowed-folders list on first run, then it's edited in the UI and persisted in the DB. There is ONE list and it grants read AND write — Aperio has no read-only tier.

#### `APERIO_ALLOWED_PATHS`

list · tier 0 (bootstrap — .env only) · default: *(unset)*

Seed only, env-only. Comma-separated absolute paths that populate the allowed-folders list on first run; you add or remove folders in the UI after that, and every change is logged. There is ONE list and it grants BOTH read and write: the model may write, edit and delete anywhere under a folder you list here. Aperio has no read-only tier. Project dir + session scratch are always allowed.

#### `APERIO_ALLOWED_PATHS_TO_READ`

list · tier 0 (bootstrap — .env only) · default: *(unset)*

DEPRECATED alias for APERIO_ALLOWED_PATHS, kept so existing .env files keep working. It never granted read-only access — Aperio has a single allowed-folders list covering read and write alike, so anything listed here is merged into that one list. Use APERIO_ALLOWED_PATHS instead.

#### `APERIO_ALLOWED_PATHS_TO_WRITE`

list · tier 0 (bootstrap — .env only) · default: *(unset)*

DEPRECATED alias for APERIO_ALLOWED_PATHS, kept so existing .env files keep working. Merged into the same single list as the other two. Use APERIO_ALLOWED_PATHS instead.

### Attachments

One size/count budget for every file a message can carry, shared by the web UI, the terminal client and the server. It also sizes the WebSocket frame cap, so an oversized file gets a stated refusal instead of a dropped connection.

#### `APERIO_ATTACHMENT_MAX_MB`

number · tier 1 (Settings UI, restart to apply) · default: `10` · advanced

Largest single attachment, in megabytes, measured before base64 encoding. Enforced at every edge that can accept a file: the browser checks it before reading, the terminal checks it before reading, and the server refuses anything that slips past either. Raising it also raises the WebSocket frame cap, which is derived from this value and the count below.

#### `APERIO_ATTACHMENT_MAX_COUNT`

number · tier 1 (Settings UI, restart to apply) · default: `5` · advanced

How many attachments one message may carry. Files past this count are refused with a note rather than silently dropped.

### Shell execution (run_shell tool)

Lets the model run a single allowlisted shell command inside the session workspace. NOT a sandbox — off by default.

#### `APERIO_ENABLE_SHELL`

select · tier 1 (Settings UI, restart to apply) · default: `auto` · options: `auto | on | off`

Gates the run_shell tool ONLY (allowlisted programs in the session workspace). auto: on when the OS sandbox (APERIO_SANDBOX) is active on this machine, and on in a container, where Aperio asks before each command; off otherwise. on: always on, also without the sandbox, where it runs programs as your user. off: never. It does NOT gate run_node_script or run_python_script: those always run, because the bundled pptx/docx/pdf skills generate documents by writing a script and running it; see SECURITY.md.

#### `APERIO_SHELL_MAX_OUTPUT_BYTES`

number · tier 1 (Settings UI, restart to apply) · default: `48000` · advanced

Max bytes of shell output captured before truncation.

#### `APERIO_SANDBOX`

select · tier 1 (Settings UI, restart to apply) · default: `auto` · options: `off | auto | on` · advanced

Runs run_node_script, run_python_script and run_shell inside an OS sandbox (macOS sandbox-exec, Linux bubblewrap). Inside it a program reads only the allowed folders, the session workspace, Aperio's skills and system files; writes only the writable folders; never reads the home folder, Aperio's var/ data or secret files (.env, keys); and connects only to APERIO_SANDBOX_ALLOWED_DOMAINS. off: no sandbox. auto: on for macOS and Linux, off in a container (the container is the boundary) and on Windows; if the sandbox cannot start (for example Linux without bubblewrap and socat), Aperio asks before each script instead, as in a container. on: always; if the sandbox cannot start, nothing runs.

#### `APERIO_SANDBOX_ALLOWED_DOMAINS`

list · tier 1 (Settings UI, restart to apply) · default: `github.com` · advanced

Comma-separated domains a sandboxed program may connect to. Every other host is blocked. Used only when APERIO_SANDBOX is on.

### Capable local models

Local llama.cpp models are lean chat models by default; list trusted ones to grant them tools + memory.

#### `APERIO_SMALL_WINDOW_TOKENS`

number · tier 1 (Settings UI, restart to apply) · default: `32768` · advanced

Context windows at or below this token count are treated as small: the per-turn tool set is capped so re-sent tool schemas don't crowd out the result and reasoning the model needs. Larger windows are never touched.

#### `APERIO_SMALL_WINDOW_MAX_TOOLS`

number · tier 1 (Settings UI, restart to apply) · default: `10` · advanced

Maximum tools attached per turn on a small-window model (see APERIO_SMALL_WINDOW_TOKENS). The recall floor and the turn's intent tools are kept first.

### Tool-call safety

Tools treated as destructive get strict handling: malformed JSON arguments are never auto-repaired (a 'fixed' string could silently corrupt a file or row) and a failed call returns a plain error instead of a coercion hint. The built-in list (write_file, edit_file, db_execute, run_shell, …) can't be weakened; you can only extend it.

#### `APERIO_EXTRA_DESTRUCTIVE_TOOLS`

list · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Comma-separated EXTRA tool names to treat as destructive, added to the built-in set. Use for your own / MCP tools that mutate state. Built-ins can't be removed — this only adds stricter handling.

#### `APERIO_TOOL_RESULT_OFFLOAD_TOKENS`

number · tier 1 (Settings UI, restart to apply) · default: `20000` · advanced

Store a complete tool result outside model context when it exceeds this token count. Aperio lowers the effective threshold to 25% of the active model context window. 0 disables the token threshold; the byte threshold still applies.

#### `APERIO_TOOL_RESULT_OFFLOAD_BYTES`

number · tier 1 (Settings UI, restart to apply) · default: `80000` · advanced

Store a complete tool result outside model context when its redacted UTF-8 content exceeds this byte count. 0 disables the byte threshold; the token threshold still applies. Stored session artifacts follow SESSION_RETENTION_DAYS; background-run artifacts follow AGENT_RUN_RETENTION_DAYS.

#### `APERIO_TURN_MAX_TOOL_STEPS`

number · tier 1 (Settings UI, restart to apply) · default: `10` · advanced

Maximum tool-calling passes allowed in one reply for the built-in provider loops (llama.cpp, DeepSeek, Anthropic, Gemini) and for Claude Code. At the limit the tools are withdrawn for one pass and the model must answer, which guarantees the turn ends (Claude Code stops there and asks you to write: continue) — the repeated-call breaker only catches the SAME call issued over and over, not a model alternating between different tools. Nothing else bounds a turn's total length, so this is the only stop. 10 leaves room for multi-step work such as making a document (load the skill, write a script, run it, fix it, run it again). Lower it to stop a lost model sooner; set to 0 to disable. (Codex has its own equivalent: CODEX_TURN_MAX_TOOL_CALLS.)

### llama.cpp (local) extras

Defaults shown — override only if your llama-server setup differs.

#### `LLAMACPP_PORT`

number · tier 1 (Settings UI, restart to apply) · default: `8080` · advanced

Port the vendored llama-server listens on (127.0.0.1 only).

#### `LLAMACPP_VENDOR_DIR`

path · tier 0 (bootstrap — .env only) · default: `vendor/llamacpp`

Private directory containing Aperio's pinned llama-server binary. Docker points this into its persistent runtime volume; normal installs keep it inside the app folder.

#### `APERIO_RUNTIME_ROOT`

path · tier 0 (bootstrap — .env only) · default: *(unset)*

Folder that holds Aperio's runtime var/ data (sessions, logs, handoffs, roundtables, artifacts, redaction maps). Empty = the folder Aperio starts in. The test runner points it at a temp folder so tests never write to the real var/. Read at module-load time.

#### `APERIO_LLAMACPP_RUNTIME_DIR`

path · tier 0 (bootstrap — .env only) · default: *(unset)*

Folder for the llama.cpp presets, state and logs. Empty = var/llamacpp under APERIO_RUNTIME_ROOT (the folder Aperio starts in when that is empty too). Set it only to move these files somewhere else. Read at module-load time.

#### `LLAMACPP_BASE_URL`

text · tier 1 (Settings UI, restart to apply) · default: `http://127.0.0.1:8080` · advanced

llama-server chat API base URL.

#### `LLAMACPP_MODEL`

text · tier 1 (Settings UI, restart to apply) · default: `unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL`

Hugging Face repo[:quant] for the main model (llama-server -hf format). Becomes the hf-repo of the router's `aperio-main` preset entry; requests send that stable alias as the `model` field (not the raw repo id, which would load a second, full-context copy).

#### `APERIO_MODEL_FACTS_OVERRIDES`

text · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

JSON object keyed by HF repo path (with optional :quant suffix) overriding both cached GGUF inspection and the curated model_facts database catalog. Each value has { sizeGB, maxContext, kvBytesPerToken, architecture?, activeParams?, diskBackedGB?, mtpHead? }. Resolution order: configured override → cached GGUF → model_facts catalog → conservative generic facts.

#### `LLAMACPP_CTX`

number · tier 1 (Settings UI, restart to apply) · default: `32768` · advanced

Context window (tokens) the app assumes for its trim/cap math. Successor of OLLAMA_NUM_CTX. The real KV cache is sized by LLAMACPP_SERVE_CTX (the model's --ctx-size in the router preset); Aperio passes this through when it starts llama-server for you.

#### `LLAMACPP_SERVE_CTX`

number · tier 1 (Settings UI, restart to apply) · default: `32768` · advanced

Successor of OLLAMA_CONTEXT_LENGTH. Server-side KV cache size (--ctx-size) for the main model in the router preset.

#### `LLAMA_CACHE`

path · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Override where llama-server caches downloaded GGUF weights. Leave unset to use the standard Hugging Face hub cache (HF_HUB_CACHE, else $HF_HOME/hub, else ~/.cache/huggingface/hub) — the same location llama-cli and every other HF tool use, so models you already have are reused instead of re-downloaded into the app folder. Set a path only to force a non-standard location.

#### `LLAMACPP_CHECK_UPDATES`

select · tier 1 (Settings UI, restart to apply) · default: `on` · options: `on | off` · advanced

on (default): each time a model loads, llama-server asks Hugging Face for a newer file of the same model and downloads it (this can be several GB). With no internet it uses the file on this machine. off: when every model is already downloaded, llama-server starts with --offline and never looks for newer files. A model that is not downloaded yet is always downloaded.

#### `LLAMACPP_THREADS`

number · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

CPU threads llama-server uses for generation and prompt processing (written as `threads` into the router preset). Unset = llama.cpp picks from the core count it sees, which inside a CPU-limited container is the host's full core count, not the limit — set it to match a container/pod CPU limit (e.g. 3 on a Raspberry Pi with a 3-core cap) so threads do not contend for a smaller quota. Positive whole numbers only; anything else is ignored. Restart to apply.

#### `LLAMACPP_THINKING`

select · tier 1 (Settings UI, restart to apply) · default: `on` · options: `on | off` · advanced

on (default): reasoning models think before they answer. off: every llama.cpp request asks the chat template to skip thinking (chat_template_kwargs.enable_thinking = false) — shorter turns and less CPU, at some cost on hard questions. The "Model thinks" switch in the web UI sets this for all chats, at once. "Show thinking" only shows or hides the text.

#### `LLAMACPP_MTP`

select · tier 1 (Settings UI, restart to apply) · default: `auto` · options: `auto | off` · advanced

auto (default): when the cached model has a multi-token prediction (MTP) head, or an mtp-*.gguf drafter file next to it, llama-server drafts a few tokens ahead and the model checks them. Code comes out faster and normal text stays about the same speed. off: never draft. Skipped when the installed llama-server is too old to know it. A model downloaded on this start gets it on the next start.

#### `APERIO_LOCAL_PERF_PROFILE`

select · tier 1 (Settings UI, restart to apply) · default: `balanced` · options: `balanced | fast-low-vram | long-context | quality` · advanced

Hardware/perf preset for the local llama.cpp engine. balanced (default) = current sizing, unchanged. fast-low-vram = lower context ceiling, quantized KV cache (-ctk/-ctv q8_0), flash attention, a MoE-preferred model pick, MoE expert layers offloaded to CPU (--n-cpu-moe), and only one resident model at a time (--models-max 1) — the biggest speed win on tight VRAM. long-context = raised context ceiling and a larger share of RAM committed to the KV cache; trades throughput for a bigger window — expect noticeably slower tokens/sec. quality = the biggest model your RAM allows, accepting slower tokens/sec.

### Context budget (all chat providers)

How much chat history is sent with each model call. Below the trim mark nothing changes, so the prompt cache stays valid; at the mark the oldest whole turns go, down to the target. Token counts are estimates (characters / 3).

#### `CONTEXT_TRIM_AT_PCT`

number · tier 1 (Settings UI, restart to apply) · default: `85` · advanced

Make room in the chat when the context reaches this percent of the whole context window (the same number as the header meter), or earlier when the next request does not fit. The model summarizes the oldest turns, and they stay available for lookup. When the summary fails, they are trimmed. 1-100.

#### `CONTEXT_TRIM_TO_PCT`

number · tier 1 (Settings UI, restart to apply) · default: `60` · advanced

Making room takes out the oldest whole turns until the history is at or below this percent of the usable window (the context window minus the system prompt, the tools and CONTEXT_OUTPUT_RESERVE). Keep it well below CONTEXT_TRIM_AT_PCT: few, big cuts keep the prompt cache. The current turn is never dropped. 1-100.

#### `CONTEXT_OUTPUT_RESERVE`

number · tier 1 (Settings UI, restart to apply) · default: `2048` · advanced

Least number of tokens kept free in the context window for the model's answer. This is a minimum, not a limit: an answer can be longer when the window has room. History never gets less room than this, even when the system prompt and tools alone fill the window.

#### `CONTEXT_TOOL_RESULT_PCT`

number · tier 1 (Settings UI, restart to apply) · default: `25` · advanced

A tool result bigger than this percent of the usable window is cut to its head and tail once, when it is first sent, and stays that way. 1-100.

#### `CONTEXT_RAG_MAX_PAIRS`

number · tier 1 (Settings UI, restart to apply) · default: `200` · advanced

Most earlier turns (a question and its answer) that one chat keeps for lookup after they leave the context window. When full, the oldest turn goes out.

### Extended thinking budgets

Tokens reserved for reasoning on providers that charge for it. 0 = off.

#### `GEMINI_THINKING_BUDGET`

number · tier 1 (Settings UI, restart to apply) · default: `0` · advanced

Tokens reserved for reasoning. 0 = off. Range when on: 512–24576.

#### `ANTHROPIC_THINKING_BUDGET`

number · tier 1 (Settings UI, restart to apply) · default: `0` · advanced

Tokens reserved for Claude's extended thinking. 0 = off (default — thinking tokens are billed output). Range when on: 1024–24576. Reasoning streams as a collapsed bubble like every other provider.

### Round-table mode (two-agent cross-review)

Boots a second verifier agent that reviews/revises answers until both agree or the round cap.

#### `ROUNDTABLE_AGENTS`

text · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

<provider>:<model>,<provider>:<model> — first = answerer, second = reviewer.

#### `ROUNDTABLE_CHARACTERS`

text · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Domain characters layered on each agent's role. "charA,charB" — first → answerer, second → reviewer.
E.g. security audit: software-architect,security-engineer.

#### `ROUNDTABLE_MAX_ROUNDS`

number · tier 1 (Settings UI, restart to apply) · default: `3` · advanced

Max review/revise rounds before giving up on agreement.

### Wiki refresh provider

Regenerate stale wiki articles with a cheaper/local provider instead of the chat model.

#### `WIKI_REFRESH_PROVIDER`

text · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

<provider>:<model> to regenerate stale wiki articles with instead of the chat model. Unset disables (serves the stale body).

#### `WIKI_REFRESH_AUTOSTART_LLAMACPP`

boolean · tier 1 (Settings UI, restart to apply) · default: `true` · advanced

Only honored for llamacpp: start the vendored llama-server on first refresh if down.

### Vision (reading images)

Which model reads images when the chat model cannot (DeepSeek, or a local model without vision). local = a llama.cpp vision model on this machine; cloud = any OpenAI-compatible API (Gemini, OpenAI, OpenRouter, Mistral, a remote llama-server…); off = no image reading. With cloud, every image goes to that provider.

#### `VISION_PROVIDER`

select · tier 1 (Settings UI, restart to apply) · default: `local` · options: `local | cloud | off` · advanced

local → start the local llama.cpp vision model on demand (needs several GB of RAM and a download).
cloud → send images to VISION_BASE_URL with VISION_MODEL.
off → never read images; answer fast that no vision model is set. Use it on a small server such as a Raspberry Pi with no cloud vision.

#### `VISION_BASE_URL`

text · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

OpenAI-compatible base URL, without /chat/completions. Examples: https://api.openai.com/v1, https://openrouter.ai/api/v1, https://generativelanguage.googleapis.com/v1beta/openai. Only for VISION_PROVIDER=cloud.

#### `VISION_API_KEY`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

API key for VISION_BASE_URL, sent as a Bearer token. Leave empty for a server with no key.

#### `VISION_MODEL`

text · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

A model at VISION_BASE_URL that reads images, e.g. gemini-2.5-flash, gpt-4.1-mini, or an OpenRouter id. Only for VISION_PROVIDER=cloud.

### Embeddings

transformers (local, no key) or voyage (cloud). EMBEDDING_DIMS must match the model — changing it needs a fresh DB.

#### `EMBEDDING_PROVIDER`

select · tier 1 (Settings UI, restart to apply) · default: `transformers` · options: `transformers | voyage`

transformers (default, fully local, no key) | voyage (cloud) | none (embeddings off; recall uses full-text only). transformers downloads mxbai-embed-large-v1 on first run.

#### `EMBEDDING_DIMS`

number · tier 1 (Settings UI, restart to apply) · default: `1024` · advanced

Vector size. Must match your embedding model; changing it requires a fresh database.

#### `VOYAGE_API_KEY`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Voyage key — dash.voyageai.com (50M tokens/month free). Only needed when EMBEDDING_PROVIDER=voyage.

#### `VOYAGE_MODEL`

text · tier 1 (Settings UI, restart to apply) · default: `voyage-3` · advanced

Voyage embedding model (used when EMBEDDING_PROVIDER=voyage).

#### `TRANSFORMERS_CACHE`

path · tier 1 (Settings UI, restart to apply) · default: `~/.cache/aperio/transformers` · advanced

Local model cache directory for the transformers embedder.

#### `APERIO_REMEMBER_DUP_SCORE`

number · tier 1 (Settings UI, restart to apply) · default: `0.85` · advanced

Duplicate bar for remember (cosine similarity, 0–1). When a new memory scores at or above this against a saved one, nothing is saved and the saved id comes back with duplicate: true. Lower = more saves treated as duplicates. Measured on mxbai-embed-large-v1 with the stored text shape (title. content): real duplicates 0.88–0.93, highest new fact 0.81. Recalibrate for other embedders.

#### `APERIO_AUTO_RECALL`

boolean · tier 1 (Settings UI, restart to apply) · default: `on` · advanced

Code recall: before each turn, search memory with the user's words and add the best matches to the user turn (never the system prompt, so the prompt cache stays valid). The model still has the recall tool. Each memory is added once per conversation. On a cloud provider the same privacy tiers apply as for the recall tool. off to disable.

#### `APERIO_RECALL_TOP_K`

number · tier 1 (Settings UI, restart to apply) · default: `5` · advanced

Code recall: the most memories added to one turn.

#### `APERIO_RECALL_MIN_SCORE`

number · tier 1 (Settings UI, restart to apply) · default: `0.50` · advanced

Code recall: lowest cosine similarity (0–1) a memory needs to be added. Measured on mxbai-embed-large-v1: 0.50 kept 24/24 relevant memories and let in 1 of 12 off-topic prompts. Recalibrate for other embedders.

#### `APERIO_RECALL_TOKEN_BUDGET`

number · tier 1 (Settings UI, restart to apply) · default: `800` · advanced

Code recall: the most tokens (chars / 3) the memory block may add to one turn. The best match comes first; a memory that does not fit is left out.

### Code & document graph

Symbol/reference index of the workspace + document index so the model can navigate code and docs.

#### `APERIO_CODEGRAPH`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)*

Build a symbol/reference index of the workspace. Off unless set to on (1, true or yes work too).

#### `APERIO_DOCGRAPH`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)*

Build a document index (MD/TXT/HTML/PDF/DOCX/XLSX/PPTX/EML). Off unless set to on (1, true or yes work too) (the lite profile turns it on by default).

#### `DOCGRAPH_CHUNK_TOKENS`

number · tier 1 (Settings UI, restart to apply) · default: `512` · advanced

Target chunk size (tokens) for document indexing.

#### `DOCGRAPH_CHUNK_OVERLAP`

number · tier 1 (Settings UI, restart to apply) · default: `64` · advanced

Token overlap between adjacent document chunks. Never more than a quarter of the chunk size: a larger value is cut to that.

#### `DOCGRAPH_XLSX_MAX_ROWS`

number · tier 1 (Settings UI, restart to apply) · default: `2000` · advanced

Max rows read per spreadsheet during document indexing.

#### `DOCGRAPH_REF_PATTERNS`

list · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Extra regex patterns (comma-separated) for cross-reference extraction, e.g. ticket IDs.

#### `DOCGRAPH_AUTO_MEMORY`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Auto-promote high-confidence docgraph facts (amount_due/grand_total + due_date/invoice_date/service_period) into the memory store for trend-question recall. Off unless set to on (1, true or yes work too).

### Background agents (scheduled, chat-less jobs)

Master switch for the background-agent scheduler and how long run history is kept.

#### `APERIO_AGENT_JOBS`

boolean · tier 1 (Settings UI, restart to apply) · default: `off` · advanced

Master switch for the background-agent scheduler. 'on' runs the enabled jobs (stored in the database, managed in the Agents panel) on their interval. Off by default — nothing fires.

#### `AGENT_RUN_RETENTION_DAYS`

number · tier 1 (Settings UI, restart to apply) · default: `0` · advanced

Days of background-agent run history to keep (GC'd daily). Unset or 0 keeps it forever; runs are also deletable in the UI.

### Agent planning loop (experimental)

Asks the model to lead multi-step turns with a machine-readable plan, then tracks drift between the plan and what actually ran.

#### `APERIO_AGENT_PLANNING`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Ask the model to lead multi-step turns with a JSON plan, then track drift between the plan and what actually ran (plan_created/plan_step/plan_drift events). Fail-safe: no plan, or an invalid one, and the turn proceeds exactly as it does with this off. Off unless set to on (1, true or yes work too).

### Privacy

How sensitive memories are handled when a cloud provider is active.

#### `APERIO_CLOUD_SENSITIVE_MODE`

select · tier 1 (Settings UI, restart to apply) · default: `withhold` · options: `withhold | redact`

How to handle tier-2 (sensitive) memories on cloud providers. 'withhold' (default) filters them out of recall results. 'redact' sends them with PII scrubbed. Tier-3 (private) is always withheld; tier-1 (normal) is always shared.

### Request timeouts (advanced)

Milliseconds. Raise if big local models or slow networks time out.

#### `DEEPSEEK_FETCH_TIMEOUT_MS`

number · tier 1 (Settings UI, restart to apply) · default: `300000` · advanced

DeepSeek API request timeout.

#### `LLAMACPP_FETCH_TIMEOUT_MS`

number · tier 1 (Settings UI, restart to apply) · default: `300000` · advanced

llama.cpp generate request timeout.

#### `LLAMACPP_STREAM_IDLE_TIMEOUT_MS`

number · tier 1 (Settings UI, restart to apply) · default: `120000` · advanced

Max time with zero bytes from a llama.cpp/Ollama streaming response before the turn is ended as stalled. Per-read, not per-turn — a long prefill still sends an SSE keep-alive ping well under this, so it does not fire during legitimate long generations.

#### `LLAMACPP_THINKING_TIMEOUT_MS`

number · tier 1 (Settings UI, restart to apply) · default: `180000` · advanced

Max time a turn may spend emitting reasoning tokens with no answer and no tool call before the stream is cut off and retried with thinking suppressed. Only counts time while reasoning keeps growing and the answer stays empty, so a turn that is actually producing output is never cut off.

#### `LLAMACPP_HEALTH_TIMEOUT_MS`

number · tier 1 (Settings UI, restart to apply) · default: `3000` · advanced

llama.cpp up/down health-check timeout.

#### `LLAMACPP_VLM_TIMEOUT_MS`

number · tier 1 (Settings UI, restart to apply) · default: `300000` · advanced

Timeout for the local VLM image-analysis bridge (the local vision model — see LLAMACPP_MODEL).

#### `LLAMACPP_VLM_IDLE_UNLOAD_MS`

number · tier 1 (Settings UI, restart to apply) · default: `600000` · advanced

On a cloud text-only provider (e.g. DeepSeek), the local vision model is started on demand for image turns and otherwise sits idle holding RAM. It is stopped after this many ms with no further vision turn, then restarted on demand again next time. Never applies to LLAMACPP_MODEL itself — only to this on-demand bridge instance.

#### `CODEX_COMPLETION_TIMEOUT_MS`

number · tier 1 (Settings UI, restart to apply) · default: `120000` · advanced

Timeout for one-shot `codex exec` completions (read-only helper calls, not the chat loop).

### Logging & diagnostics

#### `APERIO_LOG_RETENTION`

text · tier 1 (Settings UI, restart to apply) · default: `30d` · advanced

How long to keep rotated log files (e.g. 7d, 30d, 14d).

#### `LLAMACPP_LOG_RETENTION_DAYS`

number · tier 1 (Settings UI, restart to apply) · default: `1` · advanced

Days to keep per-session llama-server debug logs (var/llamacpp/<session-id>.log). Pruned daily; minimum 1.

#### `DEBUG`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Surface subprocess stderr that is hidden by default.

#### `APERIO_NO_LLAMA_LOG`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Suppress the shared llama-server log file. Session-scoped logs are still controlled by the retention setting.

#### `APERIO_LOG_CACHE_FINGERPRINT`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Diagnostic flag from the llamacpp-multiturn-latency investigation: logs a per-request KV-cache fingerprint (system/tools hash plus a per-message hash+length list) to check whether the outgoing prompt was byte-identical request to request. on to enable; off by default.

## 3 · EXTERNAL INTEGRATIONS — keys & endpoints

Credentials and connection details for third-party services. Leave blank to keep the integration off.

### GitHub integration

Token + webhook secret for the issue-triage tools. Both can also be set in the app (Settings → GitHub triage).

#### `GITHUB_TOKEN`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Personal access token for the github tools. Read needs no token for public repos; write (create/update issue) requires a `repo`-scoped token. github.com/settings/tokens. Setting this also lets run_shell's git push/clone/pull/fetch (when APERIO_ENABLE_SHELL=1) target a bare https://github.com/<owner>/<repo>.git URL, authenticated automatically — never pass credentials in the URL yourself. Named remotes (origin), ssh URLs, and any non-github.com host remain blocked.

#### `GITHUB_WEBHOOK_SECRET`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Shared secret for the issue-triage webhook (POST /api/github/webhook). When set, deliveries are HMAC-verified; unset, the route refuses all requests (503). The daily triage job also polls, so the webhook is optional.

### Web search

Key for the web_search tool. Without a key, web_search reads DuckDuckGo's results page, which DuckDuckGo can block with a bot check.

#### `TAVILY_API_KEY`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Tavily key for the web_search tool — tavily.com (free plan: 1,000 searches a month, no card). When set, web_search asks Tavily and only the search words leave the machine. Unset, web_search reads DuckDuckGo instead.

### Database tool (SQL connections)

Named connections the db_* tools can query (SQLite/Postgres/MySQL/SQL Server + the built-in 'aperio' store). Normally added in Settings → Database connections; the env var below is a headless seed.

#### `DB_CONNECTIONS`

secret · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Advanced/headless seed: a JSON array of database connections for the db_* tools. Normally you add these in Settings → Database connections (passwords are encrypted at rest there). Connections saved in the UI take precedence over names listed here. The built-in 'aperio' connection (your own store, read-only) always exists and is not listed here.

## 4 · CORE / CRITICAL — bootstrap & security

Read at startup before the database opens, so these MUST live in .env (the UI can't manage them). Wrong values can stop Aperio from starting or expose it on a network — change only with intent.

### LOGIN with an OIDC server (on / off)

One switch turns the login on or off. Read at startup, so these stay in .env.

#### `APERIO_REQUIRE_AUTH`

boolean · tier 0 (bootstrap — .env only) · default: `off`

THE LOGIN SWITCH. on = sign in first, with any OIDC login server (Keycloak, Entra ID, Auth0, Okta, Authentik, ...). off = no login. Restart Aperio after a change.
When on, every line below must be set, or Aperio does not start. The examples below are for the local BaiGanio Keycloak in Docker.

#### `APERIO_PUBLIC_URL`

text · tier 0 (bootstrap — .env only) · default: *(unset)*

The address you open in the browser, with the port. https:// only; http:// works only for localhost.

#### `APERIO_OIDC_ISSUER`

text · tier 0 (bootstrap — .env only) · default: *(unset)*

The login server: its OIDC issuer URL (for Keycloak, the realm URL).
Local Keycloak uses port 8080, and so does the local AI engine: also set LLAMACPP_PORT=8081 and LLAMACPP_BASE_URL=http://127.0.0.1:8081.

#### `APERIO_OIDC_CLIENT_ID`

text · tier 0 (bootstrap — .env only) · default: *(unset)*

Aperio's client ID on the login server. Its redirect URI there must be <APERIO_PUBLIC_URL>/auth/callback.

#### `APERIO_OIDC_CLIENT_SECRET`

secret · tier 0 (bootstrap — .env only) · default: *(unset)*

Aperio's client secret on the login server. The example is the public secret of the local test Keycloak only.

#### `APERIO_OIDC_ROLE`

text · tier 0 (bootstrap — .env only) · default: `aperio-user`

The role a person needs to open Aperio. Everyone who signs in shares one memory.

#### `APERIO_OIDC_ROLE_CLAIM`

text · tier 0 (bootstrap — .env only) · default: *(unset)*

Where the login server puts the roles: a claim name or a dot path, read from the ID token and from an access token made for Aperio. Empty = Keycloak client roles (resource_access.<client ID>.roles).
Examples: Entra ID roles, Okta groups, Auth0 https://your.app/roles, Keycloak realm roles realm_access.roles.

#### `APERIO_OIDC_SCOPES`

list · tier 0 (bootstrap — .env only) · default: *(unset)*

Extra scopes Aperio asks the login server for, split by spaces or commas. Aperio always asks for openid too. Empty = only openid (right for Keycloak).
Okta sends the groups claim only with the groups scope.

#### `APERIO_OIDC_ALLOWED_EMAILS`

list · tier 0 (bootstrap — .env only) · default: *(unset)*

For a login server that sends no roles, such as Google: these exact emails get in too, split by spaces or commas. An email counts only when the ID token marks it as checked (email_verified). Empty = no one gets in this way. When a list is set, Aperio also asks for the email scope. Restart to apply a change.

#### `APERIO_OIDC_ALLOWED_DOMAINS`

list · tier 0 (bootstrap — .env only) · default: *(unset)*

Google Workspace domains whose people get in too, compared with the hd claim in the ID token (never with the end of the email). Empty = no one gets in this way. Restart to apply a change.

#### `APERIO_LOGIN_HOURS`

number · tier 0 (bootstrap — .env only) · default: `12`

Hours until a person must sign in again (at most 720).

### Database (bootstrap)

How and where Aperio stores its data. Read at startup before anything else, so these stay in .env.

#### `DB_BACKEND`

select · tier 0 (bootstrap — .env only) · default: `sqlite` · options: `sqlite | postgres`

'postgres' (Docker required) | 'sqlite' (zero-config, default).
Default: auto-detect — Postgres if Docker is running, else SQLite.
With 'postgres', Aperio waits up to 30 seconds for the database and then stops with an error. It never uses SQLite instead.

#### `SQLITE_PATH`

path · tier 0 (bootstrap — .env only) · default: `./.sqlite/aperio.db`

Where SQLite stores data (default shown). A relative path starts from the Aperio folder, or from APERIO_RUNTIME_ROOT when it is set, never from the folder Aperio was started in.

#### `APERIO_DB_ENCRYPT`

boolean · tier 0 (bootstrap — .env only) · default: *(unset)*

Encrypt the SQLite database file on disk with AES-256-GCM. Key lives in your OS keychain. Off by default; SQLite only.

### Postgres

Only used when DB_BACKEND=postgres (or Docker is detected).

#### `POSTGRES_HOST`

text · tier 0 (bootstrap — .env only) · default: `localhost`

#### `POSTGRES_PORT`

number · tier 0 (bootstrap — .env only) · default: `5432`

#### `POSTGRES_DB`

text · tier 0 (bootstrap — .env only) · default: `aperio`

#### `POSTGRES_USER`

text · tier 0 (bootstrap — .env only) · default: `aperio`

#### `POSTGRES_PASSWORD`

secret · tier 0 (bootstrap — .env only) · default: `aperio_secret`

Change this!

#### `DATABASE_URL`

secret · tier 0 (bootstrap — .env only) · default: `postgresql://aperio:aperio_secret@localhost:8008/aperio`

### Server

#### `HOST`

text · tier 0 (bootstrap — .env only) · default: `127.0.0.1`

Default 127.0.0.1 (loopback only — safe). Set 0.0.0.0 for LAN access only if you understand the risks.

#### `IDLE_SHUTDOWN`

select · tier 1 (Settings UI, restart to apply) · default: `off` · options: `auto | on | off` · advanced

Idle auto-shutdown after the last browser tab closes. 'auto' = on only for the local llama.cpp provider; 'on' = always (the lite desktop launchers set this so a windowless/hidden server still self-stops on any provider); 'off' = never (for always-on server deployments). Defaults to 'off'. #454's mid-generation kill is fixed (an active turn now defers the shutdown), but a browser tab left in the background with no turn running still has its heartbeat throttled, so an idle tab can be shut down out from under a returning user — opt in deliberately.

#### `IDLE_TIMEOUT_SECONDS`

number · tier 1 (Settings UI, restart to apply) · default: `180` · advanced

Server + llama.cpp engine shut down this many seconds after the last tab closes.

#### `HEARTBEAT_INTERVAL_SECONDS`

number · tier 1 (Settings UI, restart to apply) · default: `60` · advanced

How often the browser pings to say a tab is still open. Keep it well under IDLE_TIMEOUT (≤ 1/3) so a throttled or dropped ping doesn't cause a false shutdown.

#### `SESSION_RETENTION_DAYS`

number · tier 1 (Settings UI, restart to apply) · default: `90`

Days to keep chats, with their files and saved tool results. Older chats are deleted. Pinned chats stay.

#### `APERIO_IDENTITY_FILE`

text · tier 1 (Settings UI, restart to apply) · default: `whoami.md` · advanced

Which identity file Aperio puts at the start of the system prompt. Give the name of a .md file inside id/ or var/id/ (a subfolder is fine); a file in var/id/ wins over one with the same name in id/. If the file is missing or outside these folders, Aperio uses whoami.md and writes a warning to the log. Restart to apply.

#### `DEFAULT_LOCALE`

text · tier 1 (Settings UI, restart to apply) · default: `en`

Server-side fallback locale when no cookie or Accept-Language match is found. Must match a locale key in public/scripts/i18n.js LOCALE_META.

#### `APERIO_UI_LANG`

text · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Language for the terminal UI. A saved CLI preference wins over this value.

#### `APERIO_CLI_PREFS`

path · tier 1 (Settings UI, restart to apply) · default: `./var/cli-prefs.json` · advanced

Optional path for persisted terminal preferences such as the examples toggle.

### Network security

#### `APERIO_ALLOWED_HOSTS`

list · tier 0 (bootstrap — .env only) · default: *(unset)*

Extra hostnames accepted by the Host-header / DNS-rebinding guard (comma-separated). Add these if you reach Aperio via a reverse proxy or LAN name.

#### `APERIO_TRUSTED_PROXIES`

list · tier 0 (bootstrap — .env only) · default: *(unset)*

Addresses of your own reverse proxies (IPs, CIDR ranges, or the names loopback, linklocal and uniquelocal, comma-separated). For calls from these addresses only, Aperio reads the visitor's address from X-Forwarded-For, so the request limits count each visitor alone. List only proxies that set or extend that header themselves. Empty = the header is ignored. Restart to apply a change.

#### `APERIO_CSP`

select · tier 0 (bootstrap — .env only) · default: `on` · options: `on | report | off`

Content-Security-Policy mode. 'on' enforces the browser policy (default), 'report' sends it as report-only during rollout, and 'off' disables CSP temporarily for troubleshooting.

#### `APERIO_AUTH_TOKEN`

secret · tier 0 (bootstrap — .env only) · default: *(unset)*

Opt-in shared-secret auth. When set, every /api request and WebSocket must present it (Authorization: Bearer, X-Aperio-Token, or ?token=). Set a long random value before exposing Aperio on a network.

#### `APERIO_CLOUD_MEMORY_WORKERS`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

By default the memory dedup worker runs only on a local provider. Set to 1 to run it with a cloud provider too. It compares stored vectors in the database and does not call the model.

#### `APERIO_ALLOW_INTERNAL_FETCH`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Allow the fetch_url tool to reach private/loopback addresses (SSRF guard off). Leave unset unless you specifically need it.

#### `APERIO_EGRESS_ALLOWLIST`

list · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Restrict outbound fetches to these hosts (comma-separated). Unset = no allowlist restriction.

#### `APERIO_PROVIDER_LOCAL`

boolean · tier 0 (bootstrap — .env only) · default: *(unset)*

Advanced, only for an outside MCP host: 1 = the model of that host runs on this machine, so it may read private memories and the agent's own notes. Never set it for a cloud model. Aperio sets the right value for its own models.

#### `APERIO_ALLOW_DEFAULT_DB_PASSWORD`

boolean · tier 0 (bootstrap — .env only) · default: *(unset)*

Advanced: bypass the startup refusal to run Postgres with the shipped default password. Do NOT set in production.

### Hosting hardening

#### `APERIO_TLS_CERT`

path · tier 0 (bootstrap — .env only) · default: *(unset)*

Opt-in TLS. Set BOTH cert + key (PEM) to serve HTTPS; leave both unset for plain HTTP on loopback. Aperio does not generate certs.

#### `APERIO_TLS_KEY`

path · tier 0 (bootstrap — .env only) · default: *(unset)*

TLS private key (PEM). See APERIO_TLS_CERT.

#### `APERIO_SESSION_KEY`

secret · tier 0 (bootstrap — .env only) · default: *(unset)*

Opt-in at-rest session encryption (AES-256-GCM). When set, session transcripts and saved tool results are encrypted on disk; existing plaintext still loads.

#### `APERIO_BROWSER`

select · tier 1 (Settings UI, restart to apply) · default: `firefox` · options: `firefox | firefox-dev | librewolf | mullvad | chrome | chromium | brave | edge | tor | ddg | default` · advanced

Which browser to open the UI in on startup (a private/incognito window). Falls back to the OS default if not installed. Use 'default' to skip the private window.

#### `APERIO_BROWSER_ISOLATED`

boolean · tier 1 (Settings UI, restart to apply) · default: *(unset)* · advanced

Launch the chosen browser with a dedicated profile under var/browser-profiles/<browser>, isolating Aperio's cookies/storage/extensions. Ignored for tor/ddg.

#### `APERIO_LOCALES_DIR`

path · tier 1 (Settings UI, restart to apply) · default: `./public/locales` · advanced

Override the directory containing terminal locale JSON files. Intended for relocations and custom bundles.
