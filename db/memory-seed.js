// db/memory-seed.js
// Baseline memories seeded when the `memories` table is empty on first boot.
// Purpose: give the user immediate signal in the sidebar + memory table, and
// give the LLM enough context to introduce itself coherently on the first turn.
//
// Source value: 'system' (mirrors the convention used by WIKI_SEED).

export const MEMORY_SEED = [
  {
    type: 'fact',
    title: 'Aperio is a local-first personal AI assistant',
    content: 'Aperio runs entirely on the user\'s machine — no telemetry, no cloud sync. It exposes a chat UI, a memory store (the table in the left sidebar), a code graph, and an LLM-authored wiki built on top of those memories.',
    tags: ['aperio', 'overview'],
    importance: 4,
  },
  {
    type: 'preference',
    title: 'Memories are how Aperio remembers you',
    content: 'Each note in the sidebar is a memory: typed (fact, preference, project, decision, solution, source, person, inference, workflow), tagged, and optionally pinned. Pinned memories surface first and bias future replies. Use the table view (top-right button in the sidebar) to browse, search, and edit them in bulk.',
    tags: ['aperio', 'memory', 'usage'],
    importance: 4,
  },
  {
    type: 'preference',
    title: 'Wiki articles are derived, memories are source-of-truth',
    content: 'The Wiki panel shows LLM-authored articles that summarise clusters of related memories. When a source memory changes, the matching wiki article is auto-marked stale and re-generated on the next pass. Treat wiki articles as views; treat memories as the data.',
    tags: ['aperio', 'wiki', 'memory'],
    importance: 3,
  },
  {
    type: 'project',
    title: 'Getting started with Aperio',
    content: 'Try one of: (1) tell the assistant a fact about yourself — it will save a memory; (2) open the Wiki panel to browse seeded articles about Aperio itself; (3) open the Code panel to search symbols in your indexed repos. Config (left sidebar) holds the provider, the API keys and all other settings. Settings (left sidebar) is for the quick model switch, text size and voice. Theme and language are in the top bar.',
    tags: ['aperio', 'onboarding'],
    importance: 3,
    pinned: 1,
  },
  {
    type: 'source',
    title: 'Where Aperio stores things on disk',
    content: 'SQLite database: .sqlite/aperio.db (see SQLITE_PATH). Sessions: var/sessions/. Uploads: var/uploads/. Skills: skills/<name>/SKILL.md. API keys and almost every other setting are on the Config page (Config in the left sidebar). The .env file at the repo root can hold them too; for each setting, the newest change wins.',
    tags: ['aperio', 'paths', 'config'],
    importance: 2,
  },
  {
    type: 'fact',
    title: 'Code graph indexes your repo — search symbols, trace callers',
    content: 'Aperio\'s code graph indexes your repository at startup (and on file changes via a watcher). Use code_search to find function/class definitions by name, code_callers to see what calls a symbol, code_callees to trace dependencies, code_context to read a source slice, and code_outline for a structural map. Indexed repos appear in the Code panel sidebar.',
    tags: ['aperio', 'codegraph', 'features'],
    importance: 4,
  },
  {
    type: 'fact',
    title: 'Shell access is guarded — allowlist and operator restrictions',
    content: 'Aperio runs scripts and shell commands inside an OS sandbox on macOS and Linux (APERIO_SANDBOX=auto): they can use only the allowed folders and the sites in APERIO_SANDBOX_ALLOWED_DOMAINS, and a card asks the user about anything outside. The shell (run_shell) is on by default only where that sandbox works (APERIO_ENABLE_SHELL=auto). On Windows and in containers each script asks before it runs. LibreOffice runs only through the office_convert tool. Only allowlisted programs can run in run_shell: node, npm, git, mkdir, ls, cat, grep, rg, find, head, tail, wc, python3, pdftoppm. Shell operators like ;, &&, ||, &, <, >, backticks, and $() are blocked. A single pipe (|) is allowed. run_node_script and run_python_script enforce file extensions (.js/.py) on their targets.',
    tags: ['aperio', 'shell', 'security', 'guardrails'],
    importance: 4,
  },
  {
    type: 'fact',
    title: 'Embeddings power semantic search — transformers by default',
    content: 'Aperio generates vector embeddings for every memory (title + content) and wiki article (title + summary + body). The default provider is HuggingFace Transformers running mixedbread-ai/mxbai-embed-large-v1 locally via ONNX — 1024 dimensions, fully offline, no API key needed. Voyage AI is the cloud alternative. Run backfill_embeddings if any memories are missing their vectors (shown as zero vectors in the store). Changing providers after data exists requires wiping the DB — dimension mismatch is fatal at startup.',
    tags: ['aperio', 'embeddings', 'features', 'vector-search'],
    importance: 4,
  },
  {
    type: 'fact',
    title: 'MCP tools run in a child process over stdio',
    content: 'Aperio launches an MCP (Model Context Protocol) subprocess at startup (node mcp/index.js) that communicates with the main server over stdio transport. All tool execution — memory read/write, wiki management, shell commands, file I/O, web fetching — happens inside this child process, not the main LLM agent loop. This boundary isolates tool side effects from the chat stream and makes the tool execution surface independently auditable. The MCP server registers 22+ tools across six modules: memory, wiki, files, shell, web, and image.',
    tags: ['aperio', 'mcp', 'architecture', 'security'],
    importance: 4,
  },
  {
    type: 'fact',
    title: 'Roundtable enables multi-model discussions',
    content: 'Aperio\'s roundtable feature lets multiple AI models discuss a topic together, each responding in turn. Configure it with ROUNDTABLE_AGENTS=provider:model,provider:model (comma-separated) and ROUNDTABLE_MAX_ROUNDS to cap the conversation length. The models read each other\'s responses and build on them — useful for design reviews, second opinions, and exploring trade-offs from different model perspectives. The feature is opt-in and requires at least two configured agents.',
    tags: ['aperio', 'roundtable', 'features', 'multi-agent'],
    importance: 3,
  },
  {
    type: 'fact',
    title: 'Skills are Markdown prompts — no engine, no weights',
    content: 'Aperio\'s skill system injects SKILL.md files into the LLM system prompt at conversation start. There is no plugin loader, no DSL, no special runtime — a skill is just a markdown file with frontmatter. Skills trigger on (1) direct name match — every word of the skill name appears in the message — or (2) keyword scoring — at least two curated keywords or description words match. Stub skills marked load: never (like coding-examples and memory-learning) are filtered out and never trigger, even on keyword matches. Skills live under skills/<name>/SKILL.md and are hot-reloaded on restart.',
    tags: ['aperio', 'skills', 'features', 'prompts'],
    importance: 4,
  },
  {
    type: 'project',
    title: 'Aperio capability exam — test this model\'s tool use',
    content: 'Aperio ships with an integration exam that tests every tool and skill against a realistic persona dataset. It covers memory recall, wiki authoring, code graph navigation, shell guardrails, skill triggering, and multi-tool chains. To take the exam, the user says "let\'s do the exam" or "run the Aperio exam." When triggered: (1) fetch the exam run-book from https://raw.githubusercontent.com/BaiGanio/aperio/refs/heads/master/.github/capability-exam/exam.md — it is a short orchestrator that lists one section file per topic. (2) First self_recall tag "aperio-exam-progress": if a checkpoint exists, offer to resume where you left off. (3) Fetch and run ONE section file at a time (never all up front) to conserve context; start with sections/00-setup.md to import the fixture. (4) Run drills strictly one at a time: announce each drill and its prompt, ask the user "Run it? (yes / no)", and only act on yes. (5) After each drill, record pass/fail/skip and update your progress checkpoint (self_remember/self_update tag "aperio-exam-progress" with a status of active|completed|abandoned; if self_* refuses on a cloud provider, write scratch/exam-progress.json instead). (6) Check in from time to time — ask whether the user wants to keep going or give up; if they give up, mark the checkpoint status:abandoned and do not proactively bring the exam up again (only restart if they ask). For cleanup, the user says "clean up the exam" — recall all memories tagged aperio-exam and forget each one, then delete any scratch/ files. The exam is versioned alongside the codebase; always fetch the latest exam.md rather than relying on local copies.',
    tags: ['aperio', 'exam', 'testing', 'onboarding'],
    importance: 5,
    pinned: 1,
  },
];
