/**
 * Aperio docs landing-page translation runtime.
 *
 * English locale is embedded inline so the page works from any protocol
 * (including file:// where fetch() is blocked by CORS).
 * Other locales are fetched on demand via fetch() — works on HTTP(S).
 * Individual fetch failures are handled gracefully.
 */

const LOCALE_CODES = [
  "en", "bg", "cs", "da", "de", "el", "es", "et", "fi", "fr", "ga",
  "hr", "hu", "it", "ja", "lt", "lv", "mt", "nl", "pl", "pt", "ro", "sk", "sl", "sv",
  "zh",
];

const I18N_STORAGE_KEY = "aperio_lang";
// ?lang=xx in the URL wins (shareable language links), then localStorage.
const urlLang = new URLSearchParams(location.search).get("lang");
const storedLang = urlLang || localStorage.getItem(I18N_STORAGE_KEY);
let currentLang = LOCALE_CODES.includes(storedLang) ? storedLang : "en";

/* ── English locale embedded inline (works file:// or HTTP) ── */
const EN_LOCALE = {
    "nav_features": "Features",
    "nav_stack": "Stack",
    "nav_tools": "Tools",
    "nav_build": "Build",
    "nav_why": "Why Aperio?",
    "nav_webui": "Web UI",
    "nav_setup": "Setup",
    "nav_lite": "Lite",
    "nav_guide": "Guides",
    "nav_coverage": "Coverage",
    "hero_eyebrow": "Open Source · Self-Hosted · Privacy-First · Local by Default",
    "hero_h1": "Every memory. Any agent.<br><span class=\"aurora-text\">Total recall.</span>",
    "hero_lead": "A self-hosted memory layer with an agent runtime built in — run any model, local or cloud, and share the same memory with Claude Code, Codex and other MCP tools.<br>Built on SQLite or Postgres with on-device embeddings. Runs 100% local by default.<br>No API keys. No cloud dependency. Your data never leaves your machine.<br><span>You are a software developer?</span> <a href=\"#setup\" style=\"color:var(--accent);text-decoration:none;font-weight:500\">✦ Try Aperio-dev</a><span style=\"font-size:.9em\"> — basic terminal comfort is required.</span><br><span>You are a normal human?</span> <a href=\"#aperio-lite\" style=\"color:var(--accent);text-decoration:none;font-weight:500\">✦ Try Aperio-lite</a><span style=\"font-size:.9em\"> — double-click and go, no tech skills needed.</span>",
    "hero_download_lite": "Download Aperio-lite",
    "hero_developer_install": "Developer install",
    "hero_github": "View on GitHub",
    "badge_local_embeddings": "Local Embeddings",
    "badge_languages": "App in 26 languages",
    "terminal_title": "aperio — local · private · yours",
    "terminal_provider": "Provider: llama.cpp (gemma-4-E4B-it-qat)",
    "terminal_db_connected": "Connected to Aperio database",
    "terminal_semantic_ready": "Embeddings available (16/16 memories) — semantic search active",
    "terminal_mcp_running": "Aperio MCP server running",
    "terminal_mcp_connected": "MCP server connected",
    "terminal_you": "You",
    "terminal_query": "what's my preferred stack?",
    "terminal_searching": "searching memories… cosine similarity 0.94",
    "terminal_based_on_memories": "Based on your memories:",
    "terminal_language": "Language",
    "terminal_backend": "Backend",
    "terminal_editor": "Editor",
    "terminal_with_mcp": "with MCP enabled",
    "terminal_remember_pnpm": "remember I switched to pnpm",
    "terminal_listening": "Listening on port",
    "terminal_port_story": "— the original l33t port. Famous in the 90s, introduced by the group 'Cult of the Dead Cow' in 1998, a ghost town on modern machines today. Ours now. Too iconic not to use! He-he ;/",
    "stat_mcp_tools": "MCP Tools",
    "stat_memory_types": "Memory Types",
    "stat_api_keys": "API Keys Required",
    "stat_vendor_lock": "Vendor Lock-in",
    "features_eyebrow": "Features",
    "features_h2": "Everything you need.<br>Nothing you don't.",
    "features_lead": "Built for developers who want AI that actually knows them. Without giving up their data or their infrastructure.",
    "feat_memory_title": "Persistent Memory",
    "feat_memory_desc": "Your memories survive every conversation, every tool, every session. 9 structured types keep things organized — facts, preferences, decisions, solutions and more. Three sensitivity tiers keep your private data safe: tier 1 shared as-is, tier 2 withheld from cloud models by default (or sent PII-redacted), tier 3 never leaves your machine.",
    "feat_self_memory_title": "Agent Self-Memory",
    "feat_self_memory_desc": "The AI keeps its own private notebook — walled off from your memories. It learns what works, remembers your style, and carries its own observations across every session.",
    "feat_search_title": "Semantic Search",
    "feat_search_desc": "Powered by on-device embeddings (mxbai-embed-large) over sqlite-vec or pgvector. Ask about your projects and get results matched by meaning, not keywords. Voyage AI optional.",
    "feat_mcp_title": "MCP Native",
    "feat_mcp_desc": "One brain shared across every agent. Claude, Cursor, Windsurf — all connect to the same database through the MCP protocol.",
    "feat_stream_title": "Real-time Streaming",
    "feat_stream_desc": "Responses stream token by token via WebSocket. Live code rendering, markdown on completion, smart auto-scroll. No waiting.",
    "feat_local_title": "Local by Default",
    "feat_local_desc": "Runs fully on your machine with llama.cpp — free, private, offline-capable. Switch to a cloud model in Settings when you need more power.",
    "feat_dedup_title": "Auto Deduplication",
    "feat_dedup_desc": "Background job finds near-duplicate memories every 10 minutes using cosine similarity. Dry-run by default — you stay in control.",
    "feat_reason_title": "Reasoning Models",
    "feat_reason_desc": "Native support for thinking models like qwen3, gemma4 and Ornith — and cloud models reason out of the box. A collapsible reasoning bubble shows the model's thought process live. Toggle it on or off anytime.",
    "feat_roundtable_title": "Two-Agent Deliberation",
    "feat_database_title": "Talk to Your Database",
    "feat_database_desc": "Connect SQLite, Postgres, MySQL or SQL Server and ask in plain English. Aperio writes the SQL — reads run instantly, and any change to your data asks you to confirm first.",
    "feat_roundtable_desc": "Toggle Discuss and two agents cross-review each other until they agree. Domain characters give each a different perspective.",
    "feat_team_title": "Team Ready",
    "feat_team_desc": "Since you own the database, Aperio grows from a personal brain to a shared team brain. Your team signs in with the login server it already uses — Keycloak, Entra ID, Auth0, Okta or Google.",
    "feat_secure_title": "Private & Secure",
    "feat_secure_desc": "Optional login through your own OIDC server, with role checks. Encrypt the database with a key kept in your OS keychain. Secrets are stripped before any cloud call, and private memories never leave your machine.",
    "feat_documents_title": "Ask Your Documents",
    "feat_documents_desc": "Point Aperio at a folder and ask in plain words. It searches PDF, Word, Excel, PowerPoint and email files by meaning, and shows which file the answer comes from.",
    "feat_files_title": "Makes Real Files",
    "feat_files_desc": "Ask for a report, a spreadsheet, a presentation or a PDF. Aperio makes the file, and you download it from the chat.",
    "feat_expert_title": "Make It Your Own Expert",
    "feat_expert_desc": "Give Aperio a role, your own skills, your documents and your databases. It becomes an assistant for your field, on your own machine.",
    "learn_more": "learn more...",
    "arch_eyebrow": "Architecture",
    "arch_h2": "Simple stack. Serious power.",
    "arch_lead": "One database. One MCP server. Six AI providers. Your brain is just a table with vectors — SQLite by default, Postgres if you prefer.",
    "arch_header": "aperio / system architecture",
    "arch_webui": "Web UI",
    "arch_webui_sub": "localhost:31337 · 4 themes · streaming",
    "arch_server": "Express Server",
    "arch_server_sub": "server.js · agent loop",
    "arch_mcp": "MCP Server",
    "arch_mcp_sub": "mcp/index.js · 75 tools · 15 categories",
    "arch_postgres_sub": "sqlite-vec · pgvector + HNSW index",
    "arch_embeddings_sub": "mxbai-embed-large-v1 · 1024 dims · zero external calls",
    "arch_voyage_sub": "optional · voyage-3 · 1024 dims · cloud upgrade",
    "arch_providers": "AI Providers",
    "arch_local_provider_desc": "default · local · free · offline capable",
    "arch_cloud_provider_desc": "optional · cloud upgrade",
    "tools_eyebrow": "MCP Tools",
    "tools_h2": "75 tools. One protocol.",
    "tools_lead": "Each one is available to any MCP-compatible agent (Claude, Cursor, Windsurf).",
    "tools_cat_memory": "Memory",
    "tools_count_6": "6 tools",
    "tool_remember_desc": "Save a new memory — auto-generates embedding for semantic retrieval",
    "tool_recall_desc": "Semantic search with cosine similarity, FTS fallback",
    "tool_update_memory_desc": "Edit by UUID — new version, old tombstoned",
    "tool_forget_desc": "Delete a specific memory by UUID",
    "tool_backfill_embeddings_desc": "Batch-generate embeddings for unembedded memories",
    "tool_deduplicate_memories_desc": "Find near-duplicates via cosine similarity",
    "tools_cat_self_memory": "Self-Memory",
    "tools_count_4": "4 tools",
    "tool_self_remember_desc": "Agent saves a note to its own private store — walled off from user memories",
    "tool_self_recall_desc": "Agent searches its own notes semantically or by full-text",
    "tool_self_update_desc": "Agent revises one of its own notes in-place",
    "tool_self_forget_desc": "Agent deletes one of its own notes",
    "tools_cat_files": "Files",
    "tools_count_9": "9 tools",
    "tools_count_7": "7 tools",
    "tools_count_10": "10 tools",
    "tool_read_file_desc": "Read any file from disk (max 500 lines)",
    "tool_write_file_desc": "Create or overwrite a file",
    "tool_append_file_desc": "Append content to end of file",
    "tool_edit_file_desc": "Search-and-replace in an existing file",
    "tool_read_docx_desc": "Read and extract text from .docx files",
    "tool_scan_project_desc": "Scan folder tree up to 3 levels deep",
    "tool_delete_file_desc": "Delete a file by path",
    "tool_generate_xlsx_desc": "Create Excel spreadsheets from data",
    "tool_generate_docx_desc": "Create Word documents programmatically",
    "tools_cat_wiki": "Wiki",
    "tool_wiki_write_desc": "Create or update a cited wiki article from memories",
    "tool_wiki_search_desc": "Hybrid FTS + semantic search across wiki articles",
    "tool_wiki_list_desc": "Browse wiki articles, newest first",
    "tool_wiki_get_desc": "Fetch a wiki article by slug with revision info",
    "tools_cat_code_graph": "Code Graph",
    "tool_code_search_desc": "Search indexed code symbols by name or doc text",
    "tool_code_repos_desc": "List all indexed repos with symbol counts",
    "tool_code_outline_desc": "List every symbol in a file with line ranges",
    "tool_code_context_desc": "Fetch source slice for a symbol by qualified name",
    "tool_code_callers_desc": "Find symbols that call the given target",
    "tool_code_callees_desc": "Find symbols called by the given target",
    "tools_cat_doc_graph": "Doc Graph",
    "tool_doc_search_desc": "Search indexed document passages by meaning",
    "tool_doc_repos_desc": "List all indexed doc folders with chunk counts",
    "tool_doc_outline_desc": "Section tree (TOC) for one document",
    "tool_doc_context_desc": "Fetch text of one section or chunk",
    "tool_doc_refs_desc": "Cross-document reference lookup (IDs, URLs, citations)",
    "tools_cat_shell": "Shell",
    "tool_run_node_script_desc": "Run a Node.js script file from an allowed folder",
    "tool_run_python_script_desc": "Run a Python 3 script file from an allowed folder",
    "tool_syntax_check_desc": "Check a JavaScript file for syntax errors",
    "tool_run_shell_desc": "Run allowlisted programs directly, no shell — off until APERIO_ENABLE_SHELL is on",
    "tools_cat_web": "Web",
    "tools_count_2": "2 tools",
    "tool_fetch_url_desc": "Fetch a URL, strip HTML, truncate to 15k chars",
    "tool_web_search_desc": "Search the web via DuckDuckGo, return ranked results",
    "tools_cat_image": "Image",
    "tools_count_3": "3 tools",
    "tool_read_image_desc": "Load an image from disk so the model can see it",
    "tool_preprocess_image_desc": "Optimize image for local vision models",
    "tool_describe_image_desc": "Generate a text description of an image",
    "tools_cat_github": "GitHub",
    "tools_count_5": "5 tools",
    "tool_fetch_github_issue_desc": "Read a GitHub issue with comments and metadata",
    "tool_create_github_issue_desc": "Open a new issue on a GitHub repository",
    "tool_update_github_issue_desc": "Edit an existing GitHub issue",
    "tool_list_github_issues_desc": "List open issues for triage across repos",
    "tool_record_issue_triage_desc": "Record a triage verdict for an issue",
    "tools_cat_data": "Data",
    "tool_export_data_desc": "Export memories & wiki to a portable JSON file",
    "tool_import_data_desc": "Import memories & wiki from an export file",
    "tools_cat_database": "Database",
    "tool_db_connections_desc": "List available database connections (never exposes credentials)",
    "tool_db_schema_desc": "Introspect tables, columns, indexes, and foreign keys",
    "tool_db_query_desc": "Run ONE read-only SQL statement with parameterized bindings",
    "tool_db_execute_desc": "Propose a write/DDL statement — confirm-before-write flow",
    "tool_remember_prompt": "Remember that we deploy to production on Tuesdays only, and never after 4pm.",
    "tool_recall_prompt": "What did we decide about rate limiting on the public API?",
    "tool_update_memory_prompt": "Update the memory about our staging URL — it moved to staging.internal.acme.dev.",
    "tool_forget_prompt": "Forget the note about the old Redis credentials — that setup is gone.",
    "tool_backfill_embeddings_prompt": "Some older notes aren't showing up in semantic search — generate the missing embeddings.",
    "tool_deduplicate_memories_prompt": "I've saved that deploy note three times. Find the near-duplicates and show me before deleting anything.",
    "tool_self_remember_prompt": "Note down for yourself how I like commit messages written, so you don't have to ask me again.",
    "tool_self_recall_prompt": "Before you start, check your own notes on how this repo's tests are usually run.",
    "tool_self_update_prompt": "Your note about my timezone is stale — I moved to UTC+3. Fix your own record.",
    "tool_self_forget_prompt": "Drop your note about preferring tabs — we moved that repo to spaces months ago.",
    "tool_read_file_prompt": "Open lib/config.js and explain what the precedence chain actually does.",
    "tool_write_file_prompt": "Write a fresh docker-compose.yml for a Postgres 16 + pgvector setup under ./infra.",
    "tool_append_file_prompt": "Append today's decisions to the bottom of NOTES.md, dated.",
    "tool_edit_file_prompt": "In server.js, make every hardcoded port 3000 read from process.env.PORT instead.",
    "tool_read_docx_prompt": "Read the requirements.docx the client sent and list every hard requirement as bullets.",
    "tool_scan_project_prompt": "Scan this repo three levels deep and tell me where the auth code actually lives.",
    "tool_delete_file_prompt": "Delete the leftover config.old.json — but check nothing references it first.",
    "tool_generate_xlsx_prompt": "Turn last month's invoice list into an .xlsx with one sheet per client.",
    "tool_generate_docx_prompt": "Draft the release notes as a .docx I can send to the non-technical stakeholders.",
    "tool_wiki_write_prompt": "Write up everything we know about the billing pipeline as a wiki article, and cite the memories you used.",
    "tool_wiki_search_prompt": "Search the wiki for anything we've written about incident postmortems.",
    "tool_wiki_list_prompt": "What wiki articles do we have, newest first? I want to see what has gone stale.",
    "tool_wiki_get_prompt": "Pull up the 'deploy-process' article and tell me when it was last revised.",
    "tool_code_search_prompt": "Find every symbol whose name or docs mention 'embedding queue'.",
    "tool_code_repos_prompt": "Which repos are indexed right now, and how many symbols does each one have?",
    "tool_code_outline_prompt": "Give me the outline of lib/agent/index.js — every function with its line range.",
    "tool_code_context_prompt": "Show me the source of AgentOrchestrator.runTurn so I can see what it actually does.",
    "tool_code_callers_prompt": "Who calls validatePath? I want the blast radius before I change its signature.",
    "tool_code_callees_prompt": "What does startLlamaCpp call internally? Trace one level down.",
    "tool_doc_search_prompt": "Search our documents for the passage about data retention obligations.",
    "tool_doc_repos_prompt": "Which document folders are indexed, and how many chunks does each hold?",
    "tool_doc_outline_prompt": "Show me the section tree of the vendor contract PDF.",
    "tool_doc_context_prompt": "Fetch the full text of section 7.2 from that contract.",
    "tool_doc_refs_prompt": "Which of our documents reference invoice INV-2024-0912?",
    "tool_run_node_script_prompt": "Write and run a quick Node script that counts the rows per table in that SQLite file.",
    "tool_run_python_script_prompt": "Run a Python script to chart last week's latency numbers from this CSV.",
    "tool_syntax_check_prompt": "Check that the file you just edited still parses before we commit it.",
    "tool_run_shell_prompt": "Run the test suite and show me only the failures.",
    "tool_fetch_url_prompt": "Fetch that changelog URL and tell me whether anything in it breaks the version we pin.",
    "tool_web_search_prompt": "Search the web for the currently recommended way to pin pgvector on Postgres 16.",
    "tool_read_image_prompt": "Read this screenshot of the error dialog and tell me what the stack trace says.",
    "tool_preprocess_image_prompt": "This scan is too big for the local vision model — optimize it before you read it.",
    "tool_describe_image_prompt": "Describe what's in this dashboard screenshot so I can paste it into the report.",
    "tool_fetch_github_issue_prompt": "Read issue #327 with all its comments and summarize what is actually blocking it.",
    "tool_create_github_issue_prompt": "Open an issue for that flaky path test — include the failure output and a repro.",
    "tool_update_github_issue_prompt": "Update issue #290 with the workaround we found and re-label it as confirmed.",
    "tool_list_github_issues_prompt": "List the open issues across our repos so we can triage them this morning.",
    "tool_record_issue_triage_prompt": "Record my verdict on #312: won't fix, superseded by the new config layer.",
    "tool_export_data_prompt": "Export all memories and wiki articles to a JSON file I can back up.",
    "tool_import_data_prompt": "Import the export from my old laptop and tell me what got merged and what was skipped.",
    "tool_db_connections_prompt": "Which databases can you reach right now?",
    "tool_db_schema_prompt": "Show me the schema of the orders table — columns, indexes and foreign keys.",
    "tool_db_query_prompt": "How many orders were placed last week, grouped by status?",
    "tool_db_execute_prompt": "Add a nullable 'cancelled_at' column to orders — show me the SQL before you run it.",
    "flip_see_prompt": "See the prompt",
    "flip_everyday_prompt": "Everyday prompt",
    "flip_back": "Back",
    "team_shared_decisions_title": "Shared Decisions",
    "team_shared_decisions_front": "Six months later, nobody remembers why you picked one vendor over the other. The Slack thread is archived, the RFC was never written — and the same debate starts again from zero.",
    "team_shared_decisions_prompt": "Before we move the billing workers off Fly.io — pull everything we've stored about that hosting decision. Why did we choose Fly over Railway, what cost assumptions did we make, and which of those still hold now that we run three always-on services?",
    "team_project_knowledge_title": "Project Knowledge",
    "team_project_knowledge_front": "Every project has a stack, an owner and a dozen unwritten conventions that live in one person's head. Each context switch turns into an archaeology dig.",
    "team_project_knowledge_prompt": "I'm picking up a ticket on Project Atlas and I haven't touched it in two months. Remind me of the stack, who owns which part, the conventions we agreed on for migrations, and anything we decided never to do again in that repo.",
    "team_onboarding_title": "Onboarding",
    "team_onboarding_front": "A new teammate joins and the same twenty questions get answered for the fifth time — in DMs, out of band, slightly differently every time.",
    "team_onboarding_prompt": "A new backend dev starts Monday. Draft their first-week guide from our team memory: which repos they need, what access to request and from whom, how our deploy flow actually works, and the three gotchas that bite everyone in week one.",
    "team_runbooks_title": "Runbooks",
    "team_runbooks_front": "It's 2am, production is down, and the one person who remembers the recovery order is asleep, on a plane, or no longer at the company.",
    "team_runbooks_prompt": "Postgres connections are maxed out in production and the API is timing out. Walk me through our recovery runbook step by step — and tell me whether we've hit this before, what actually fixed it last time, and what we said we'd change afterwards.",
    "team_people_context_title": "People Context",
    "team_people_context_front": "Knowing who to ask — and how they prefer to be asked — is half the job. That knowledge usually lives nowhere except in the habits of whoever has been here longest.",
    "team_people_context_prompt": "I need a decision on the analytics schema by Thursday. Who owns that area, which timezone are they in, do they prefer async or a call — and has anyone already raised concerns about this schema that I should read before I ask?",
    "team_cross_project_search_title": "Cross-Project Search",
    "team_cross_project_search_front": "Some questions span every repo you own — \"where else do we do this?\" No single codebase can answer them, and no one has time to check them all.",
    "team_cross_project_search_prompt": "Stripe is deprecating the API version we pin. Search across every project in memory: which ones integrate Stripe, which version each one pins, who owns them, and what we'd have to touch to upgrade each.",
    "build_eyebrow": "Extensibility",
    "build_h2": "Build on top.<br>Make it yours.",
    "build_lead": "Aperio is a foundation, not a finished product. The source is fully open — fork it, extend it, repurpose it.<br>Here's what you can build on top.",
    "build_mem_tag": "Memory Layer",
    "build_mem_title": "Custom Memory Types",
    "build_mem_desc": "The schema is yours to extend. Add new memory types, extra metadata columns, TTL logic, or per-project namespacing. SQLite and Postgres both give you full flexibility.",
    "build_mcp_tag": "MCP Layer",
    "build_mcp_title": "New MCP Tools",
    "build_mcp_desc": "Adding a tool is a new module in <code style=\"font-family:var(--font-mono);color:var(--indigo);font-size:12px\">mcp/tools/</code>, registered in <code style=\"font-family:var(--font-mono);color:var(--indigo);font-size:12px\">mcp/index.js</code>. Expose calendar access, email drafting, browser control — any action you want your agents to take.",
    "build_ai_tag": "AI Layer",
    "build_ai_title": "Swap the Embedding Model",
    "build_ai_desc": "mxbai-embed-large runs on-device via transformers by default — zero external calls. Swap in Voyage AI for higher quality, or add OpenAI, Cohere, or any provider with a vectors API in code.",
    "build_ui_tag": "UI Layer",
    "build_ui_title": "Replace or Extend the UI",
    "build_ui_desc": "The web interface is plain HTML, CSS and JavaScript in public/, talking over WebSocket. Rip it out and build a VS Code extension, a mobile app, a CLI, a Chrome sidebar — the server API stays the same.",
    "build_agent_tag": "Agent Layer",
    "build_agent_title": "Multi-Agent Memory Sharing",
    "build_agent_desc": "Run multiple specialized agents that all share one brain. A research agent stores findings, a coding agent reads context, a writing agent pulls preferences — all from the same database.",
    "build_background_title": "Background Agents",
    "build_background_desc": "Scheduled, autonomous agents that run without a chat turn. Define jobs in the database, set interval or file-watcher triggers, and let them handle deduplication, wiki refresh, code indexing — silently, in the background.",
    "build_data_tag": "Data Layer",
    "build_data_title": "Memory Analytics & Insights",
    "build_data_desc": "Query your own memory graph. Build dashboards showing what topics you think about most, decision patterns over time, knowledge gaps, or memory growth by week.",
    "build_team_tag": "Team Layer",
    "build_team_title": "Team Shared Memory",
    "build_team_desc": "Since you own the database, Aperio scales from personal to team brain with two changes: update the system prompt to team context, seed team memories.",
    "build_cta_title": "Got an idea? Build it and share it.",
    "build_cta_sub": "Open a PR, open an issue, or fork it and take it somewhere new. Aperio is a starting point.",
    "build_fork_btn": "Fork on GitHub",
    "compare_eyebrow": "Why Aperio",
    "compare_h2": "Your data. Your rules.",
    "compare_lead": "Commercial memory services are great products.<br>Aperio is a different choice — self-hosted, open source, fully customizable.",
    "compare_th_feature": "Feature",
    "compare_th_cloud": "Cloud Services",
    "compare_row_ownership": "Data ownership",
    "compare_ap_ownership": "100% yours — your own database",
    "compare_cl_ownership": "Vendor's servers",
    "compare_row_cost": "Monthly cost",
    "compare_ap_cost": "Free (self-hosted)",
    "compare_cl_cost": "$20–100 / month",
    "compare_row_local_ai": "Local AI support",
    "compare_ap_local_ai": "llama.cpp built-in",
    "compare_cl_local_ai": "Cloud only",
    "compare_row_fs_tools": "File system tools",
    "compare_ap_fs_tools": "read · write · append",
    "compare_cl_fs_tools": "Not available",
    "compare_row_source": "Full source access",
    "compare_ap_source": "Open source — fork it",
    "compare_cl_source": "Closed API",
    "compare_row_mcp": "MCP integration",
    "compare_ap_mcp": "Native protocol",
    "compare_cl_mcp": "Varies",
    "compare_row_offline": "Works offline",
    "compare_ap_offline": "With llama.cpp",
    "compare_cl_offline": "Requires internet",
    "compare_row_nodev": "Non-developer friendly",
    "compare_ap_nodev": "Aperio-lite — double-click & go",
    "compare_cl_nodev": "Requires dev setup",
    "compare_row_team": "Team memory",
    "compare_ap_team": "Shared DB — one brain for the team",
    "compare_cl_team": "Varies by plan",
    "webui_eyebrow": "Web UI",
    "webui_h2": "See it in action.",
    "webui_lead": "Local AI · persistent memory · streaming responses · 4 themes.",
    "setup_eyebrow": "Quick Start",
    "setup_h2": "Up in 5 minutes.",
    "setup_lead": "Three ways in — pick your comfort level. Everything runs 100% local by default: no API keys, no cloud.",
    "setup_method_lite": "1 · Aperio-lite",
    "setup_method_lite_desc": "<strong>No code, no terminal.</strong> Download → unzip → double-click. A browser wizard installs everything and downloads one curated model, or uses one you already have.",
    "setup_jump_lite": "Jump to the lite guide →",
    "setup_method_command": "2 · One command",
    "copy": "Copy",
    "setup_comment_clone_release": "# clones the release branch → starts Aperio",
    "setup_comment_rerun": "# re-run anytime to update in place —",
    "setup_comment_preserved": "# your memory database is preserved",
    "setup_method_source": "3 · From source",
    "setup_method_source_desc": "<strong>Full control</strong> — clone the repository and run it yourself. Node 24+; SQLite by default, Postgres optional. Step-by-step below.",
    "setup_source_eyebrow": "Method 3 · From source",
    "step1_title": "Clone & install dependencies",
    "setup_comment_dev_branch": "# dedicated developer branch - no extra files",
    "setup_comment_install": "# install dependencies",
    "step2_title": "Ready for use .env.example in the project folder",
    "setup_comment_db_detect": "# DB_BACKEND auto-detects: SQLite (default) or Postgres",
    "setup_comment_database_url": "# DATABASE_URL=postgresql://…  — only if you choose Postgres",
    "step3_title": "Databases",
    "setup_comment_sqlite": "# default: SQLite + sqlite-vec — nothing to install",
    "setup_comment_postgres": "# optional: Postgres + pgvector instead",
    "step4_title": "Pull the models",
    "setup_comment_start_engine": "# start the engine from separate terminal",
    "setup_comment_budget_llm": "# best LLM on low budget",
    "setup_available_options": "Available options:",
    "setup_comment_embeddings": "# embeddings run on-device (transformers) — no model to pull",
    "step5_title": "Launch Aperio Web UI",
    "setup_comment_project_root": "# start from the project root",
    "setup_comment_local_url": "# opens at localhost:31337",
    "setup_comment_cloud_url": "# cloud (provider from .env) -> localhost:1701",
    "step6_title": "Use Aperio chat in the terminal",
    "setup_comment_local": "# local (llama.cpp)",
    "setup_comment_docker_detect": "# auto-detect if any Docker - uses SQLite as fallback",
    "setup_comment_cloud": "# cloud (provider from .env)",
    "setup_tip": "✅ Tip: Check out project <a href=\"https://github.com/BaiGanio/aperio/blob/master/README.md\" target=\"_blank\">README.md</a> for extensive documentation, troubleshooting, and advanced configuration options.",
    "lite_eyebrow": "Aperio-lite · For non-code humans",
    "lite_h2": "Small tool. Big ideas. 🧐<br><span class=\"aurora-text\">No coding skills required.</span>",
    "lite_lead": "The fastest path to your own private AI.<br>Runs 100% on your machine. No Money. No Cloud. No <code>register your email</code> here and there.<br><strong>Download → unzip → double-click. That's it.</strong>",
    "lite_badge_launch": "Double-click Launch",
    "lite_badge_uninstall": "Uninstaller included",
    "lite_flow_header": "the whole flow — once is enough",
    "lite_flow_download": "📥 Download",
    "lite_flow_unzip": "📂 Unzip",
    "lite_flow_setup": "▶️ Run START → (one-time) setup",
    "lite_flow_browser": "Browser opens automatically",
    "lite_macos_steps": "<div>1. Download, unzip, open in Finder</div>\n            <div>2. <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">START.sh</code> is right at the top level (the <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">how-to</code> folder holds a printable guide)</div>\n            <div>3. Open a terminal in that folder and run <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">bash START.sh</code></div>\n            <div>4. One-time setup in the browser → done</div>\n            <div>5. Next time, double-click the <strong>Aperio</strong> icon it puts on your Desktop (no terminal window)</div>\n            <div style=\"color:var(--accent);margin-top:6px\">✅ Default browser opens automatically at<br><code style=\"font-family:var(--font-mono);font-size:11px\">http://localhost:31337</code></div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>",
    "lite_windows_steps": "<div>1. Download, unzip, open in File Explorer</div>\n            <div>2. <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">START.bat</code> is right at the top level (the <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">how-to</code> folder holds a printable guide)</div>\n            <div>3. Double-click <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">START.bat</code></div>\n            <div style=\"opacity:.6;font-size:12px\">❗ “Windows protected your PC”? Click More info → Run anyway</div>\n            <div>4. One-time setup in the browser → done</div>\n            <div>5. Next time, double-click the <strong>Aperio</strong> icon it puts on your Desktop (no terminal window)</div>\n            <div style=\"color:var(--accent);margin-top:6px\">✅ Default browser opens automatically at<br> <code style=\"font-family:var(--font-mono);font-size:11px\">http://localhost:31337</code></div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>",
    "lite_linux_steps": "<div>1. Download, unzip, open in your file manager</div>\n            <div>2. <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">START.sh</code> is right at the top level (the <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">how-to</code> folder holds a printable guide)</div>\n            <div>3. Open a terminal in that folder and run <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">bash START.sh</code></div>\n            <div>4. One-time setup in the browser → done</div>\n            <div>5. Next time, double-click the <strong>Aperio</strong> icon it puts on your Desktop (no terminal window)</div>\n            <div style=\"color:var(--accent);margin-top:6px\">✅ Default browser opens automatically at<br> <code style=\"font-family:var(--font-mono);font-size:11px\">http://localhost:31337</code></div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>",
    "lite_no_skills_title": "No tech skills required",
    "lite_no_skills_desc": "<div><strong>Nothing to configure.</strong></div>\n            <div>✅ No databases to set up.<br>✅ No config files to edit.<br>✅ No environment variables.<br>✅ No package managers.</div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>\n            <div><strong>Just download and double-click.</strong></div>\n            <div>First run installs everything automatically in the background.<br>You'll see a terminal window — that's normal.<br> The terminal is yours GOD EYE on what is happening.</div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>",
    "lite_updates_title": "Feature updates",
    "lite_updates_desc": "<div><strong>Download the latest release.</strong></div>\n            <div>✅ Windows<br>- Right-click on the zip and select \"Extract All...\"<br>- In the dialog, specify your <code>aperio-lite</code> folder.<br>✅ macOS/Linux (Terminal - fastest)<br>- <code>unzip aperio-lite.zip -d ~/aperio-lite</code></div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>\n            <div><strong>Installed with the one-liner? Even easier.</strong></div>\n            <div>Re-run the install command (or <code>git pull</code> in the folder) — it fast-forwards to the latest release and keeps your memory database. No re-download.</div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>\n            <div><strong>Your data stays untouched.</strong></div>            \n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>\n            <div><strong>❗ Might want to export your memories first.</strong></div>\n            <div>- You'll have your data even if the update fails</div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>",
    "lite_uninstall_title": "subsequent runs & Uninstall",
    "lite_uninstall_desc": "<div><strong>Every run after the first run?</strong></div>\n            <div>Double-click the desktop shortcut. That's it.</div>\n            <div>Terminal: <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">bash START.sh</code></div>\n            <div style=\"color:var(--accent);margin-top:6px\">✅ If you can open a browser, you can run Aperio.</div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>\n            <div><strong>How to remove it if I do not like it?</strong></div>\n            <div>1. Run <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">bash uninstall.sh</code> (macOS/Linux) or double-click <code style=\"font-family:var(--font-mono);background:var(--bg-raised);padding:1px 5px;border-radius:0;color:var(--accent)\">uninstall.bat</code> (Windows)</div>\n            <div>2. Delete the unzipped folder</div>\n            <div style=\"color:var(--accent);margin-top:6px\">✅ Engine, dependencies, database, logs and the Desktop launcher are removed.<br>- Left in place: Node.js and the AI model caches outside the folder (the uninstaller tells you where).</div>\n            <div style=\"border-top:1px solid var(--border);margin:12px 0\"></div>",
    "lite_terminal_btn": "I prefer the terminal",
    "cta_tagline": "Open source · local by default · free forever",
    "cta_h2": "Your AI has been<br><span class=\"aurora-text\">amnesiac?</span><br>Fix that today.",
    "cta_sub": "Self-hosted. Takes 5 minutes.",
    "cta_star": "Star on GitHub",
    "cta_docs": "Read the docs",
    "cta_origin": "From Latin <em>aperire</em> — to open, to reveal, to bring into the light ✨",
    "footer_warning": "⚠️ Warning: Excessive use of AI agents may cause your brain to atrophy, leading to irreversible stupidity. Use responsibly.",
    "wallpaper_note": "Free goodies · wallpapers, avatar, sticker, icon · click to preview, yours to keep",
    "wallpaper_desktop": "Desktop",
    "wallpaper_phone": "Phone",
    "wallpaper_avatar": "Avatar",
    "wallpaper_sticker": "Sticker",
    "wallpaper_icon": "Icon",
    "quote_1": "All inquiry and all learning is but recollection.",
    "quote_1_by": "Plato, Meno 81d",
    "quote_2": "This invention will produce forgetfulness in the minds of those who learn to use it.",
    "quote_2_by": "Plato, Phaedrus 275a",
    "quote_3": "Memory is the treasury and guardian of all things.",
    "quote_3_by": "Cicero, De Oratore I.18",
    "quote_4": "Great is this power of memory, exceedingly great, O my God.",
    "quote_4_by": "Augustine, Confessions X.8",
    "quote_5": "Memory, the mother of the Muses.",
    "quote_5_by": "Plato, Theaetetus 191d",
    "quote_6": "Letters: the memory of all things, mother of the Muses.",
    "quote_6_by": "Aeschylus, Prometheus Bound 460",
    "quote_7": "I come to the fields and vast palaces of memory.",
    "quote_7_by": "Augustine, Confessions X.8",
    "quote_8": "A liar should have a good memory.",
    "quote_8_by": "Quintilian, Institutio Oratoria IV.2.91",
    "quote_9": "Memory is the preservation of perception.",
    "quote_9_by": "Plato, Philebus 34a",
    "quote_10": "Memory is of the past.",
    "quote_10_by": "Aristotle, On Memory 449b",
    "quote_11": "All is ephemeral, both what remembers and what is remembered.",
    "quote_11_by": "Marcus Aurelius, Meditations IV.35",
    "quote_12": "It's a poor sort of memory that only works backwards.",
    "quote_12_by": "Lewis Carroll, Through the Looking-Glass",
    "quote_13": "Memory is the diary that we all carry about with us.",
    "quote_13_by": "Oscar Wilde, The Importance of Being Earnest",
    "wallpaper_download": "Download",
    "page_title": "Aperio | Self-Hosted AI Memory Layer & MCP Server",
    "copy_done": "✓ Copied",
    "langmap_heading": "Choose your language",
    "langmap_count": "{n} languages · {m} on the way",
    "langmap_search": "Search languages…",
    "langmap_available": "Available",
    "langmap_soon": "Coming soon",
    "langmap_not_yet": "not translated yet",
    "langmap_soon_hint": "coming soon",
    "langmap_view_europe": "Europe",
    "langmap_view_world": "World",
    "langmap_hint": "drag to pan · scroll to zoom",
    "langmap_legend_available": "available",
    "langmap_legend_not": "not yet",
    "langmap_foot": "Don't see yours? Aperio's agent understands you anyway — just write in any language.",
    "langmap_switched": "Language switched to {name}"
};

/* ── Translation state ── */
let TRANSLATIONS = { en: EN_LOCALE };

/**
 * Fetch a single locale file over HTTP. Returns null on failure.
 */
async function loadOneLocale(code) {
  try {
    const res = await fetch(`locales/${code}.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { code, data: await res.json() };
  } catch (e) {
    console.warn(`Aperio i18n: failed to load locales/${code}.json`, e.message);
    return null;
  }
}

function t(key, params) {
  const raw = TRANSLATIONS[currentLang]?.[key] ?? TRANSLATIONS.en?.[key] ?? key;
  if (!params) return raw;
  return raw.replace(/\{(\w+)\}/g, (m, name) => (params[name] != null ? params[name] : m));
}

function applyTranslations() {
  document.querySelectorAll("[data-i18n]").forEach((element) => {
    element.textContent = t(element.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-html]").forEach((element) => {
    element.innerHTML = t(element.dataset.i18nHtml);
  });
  document.querySelectorAll("[data-i18n-attr-placeholder]").forEach((element) => {
    element.placeholder = t(element.dataset.i18nAttrPlaceholder);
  });
  document.querySelectorAll("[data-i18n-attr-title]").forEach((element) => {
    element.title = t(element.dataset.i18nAttrTitle);
  });
  document.querySelectorAll("[data-i18n-attr-aria-label]").forEach((element) => {
    element.setAttribute("aria-label", t(element.dataset.i18nAttrAriaLabel));
  });
  document.title = t("page_title");
  document.documentElement.lang = currentLang;
  document.dispatchEvent(new CustomEvent("aperio:lang-changed", { detail: { lang: currentLang } }));
}

/**
 * Switch to a different language. Fetches the locale file on demand
 * if not already cached. Falls back to English gracefully on failure.
 */
async function setLang(lang) {
  if (!LOCALE_CODES.includes(lang)) return;

  if (!TRANSLATIONS[lang]) {
    const result = await loadOneLocale(lang);
    if (result) {
      TRANSLATIONS[result.code] = result.data;
    } else if (lang !== "en") {
      return; // stay on current lang
    }
  }

  currentLang = lang;
  localStorage.setItem(I18N_STORAGE_KEY, lang);
  applyTranslations();

  const select = document.getElementById("langSelect");
  if (select) select.value = lang;
  const globeCode = document.getElementById("langMapBtnCode");
  if (globeCode) globeCode.textContent = lang;
}

document.addEventListener("DOMContentLoaded", async () => {
  // English is always available (inline). Try to load the user's
  // saved locale on top — if it fails (e.g. file://), English stays.
  if (currentLang !== "en") {
    const result = await loadOneLocale(currentLang);
    if (result) TRANSLATIONS[result.code] = result.data;
  }

  applyTranslations();

  const select = document.getElementById("langSelect");
  if (select) {
    select.value = currentLang;
    select.addEventListener("change", (e) => setLang(e.target.value));
  }
  const globeCode = document.getElementById("langMapBtnCode");
  if (globeCode) globeCode.textContent = currentLang;
});
