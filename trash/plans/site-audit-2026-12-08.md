# Site audit — docs/ vs the app (2026-12-08)

Read-only audit. 7 agents, one per page group. Ground truth = code, not other docs.
Nothing in docs/ was changed.

## App bugs found on the way (not site text) — re-checked by hand

1. `APERIO_ENABLE_SHELL`: `mcp/tools/shell.js:76` checks `=== "1"`. AGENTS.md says set it to `on`. If the env value reaches the MCP child as `on`, run_shell stays off. Check how lib/config.js passes boolean env to the child before fixing.
2. macOS lite uninstall leaves the Desktop icon: `.github/lite/START.sh:92` makes `~/Desktop/Aperio.app`, `.github/lite/uninstall.sh:56` removes only `Aperio.command`.
3. `.github/workflows/cd.k3s-deploy.yml:47` declares `skip_build`; no step reads it.
4. Standalone MCP (Claude Desktop / `claude mcp add`): `SQLITE_PATH` default `./.sqlite/aperio.db` is relative to cwd, and `mcp/index.js` never changes dir. Started from another folder, it opens a new empty DB. The Connecting manual's steps hit this.
5. `origin/dev` branch has no `bootstrap.js` and no `id/`; `lib/server.js:28` imports `../bootstrap.js`. A dev-branch clone cannot start. The Setup manual tells users to clone `-b dev`.
6. `lib/config.js:381` help for `APERIO_AGENT_JOBS` names `var/agents/jobs.json` and `docs/background-agents.md`; jobs live in the DB now, that doc does not exist.

Agent claim checked and FALSE: "guides.html links to evaluate/index.html" — it is only a CSS comment.

## Cross-cutting site themes

- Tool counts: site says 54 tools / 12 categories; code registers 74 in 14 modules (no Self-Wiki or Extraction category on the site). FEATURES.md:130 also says 54.
- Old model lineup (Ollama era: phi4-mini, llama3.1, "Gemma 4 12B", qwen3:4b tags) on guides.html, tours/, index.html. Code catalog: gemma4 e4b-qat (default), e2b-qat, qwen3.5 9b, qwen3.6 35b-a3b-mtp, gemma4 26b-a4b, qwen2.5vl 7b.
- "Chat-only" models / capability gate: removed in code; every model gets tools.
- `LLAMACPP_VLM_MODEL` / `OLLAMA_VLM_MODEL` / dedicated vision model: removed; vision uses the curated default.
- Postgres framed as the default; SQLite is the default.
- `trash/…` output paths in evaluate suites: writes inside the repo now go to `var/scratch/<session>/` (#611), so verify commands miss the files.
- "all six evaluation suites" / "65+ drills": now 14 suites / 132 drills.
- Lite "no traces" uninstall claims: model cache, nvm, Desktop launcher stay.
- translations.js `feat_memory_desc` says 8 types (HTML says 9); fixes to index.html strings must also go to translations.js + 26 locale files.

---

## index_a

I audited `docs/index.html` lines 1–1000 against the code without changing anything. The main problem is the tool section: the code registers 74 MCP tools in 14 groups, but the page says 54 tools in 12 categories, and five category counts are low.

**Wrong or doubtful claims**

- `index.html:179` (stat), `:268`, `:298` (key `tools_h2`) — "54 MCP Tools", "54 tools · 12 categories" — the code registers 74 tools from 14 modules. The site has no Self-Wiki or Extraction category. — `mcp/index.js:144-157`, `:179-192` — **wrong**
- `:301` Memory "6 tools" (key `tools_count_6`) — there are 7; `propose_memory` is missing — `mcp/tools/memory.js:48` — **wrong**
- `:419` Self-Memory "4 tools" — the count is right, but `self_wiki_write` and `self_wiki_get` are listed nowhere on the site — `mcp/tools/self-wiki.js:19,36` — **outdated**
- `:499` Files "9 tools" (key `tools_count_9`) — there are 10; `grep_files` is missing — `mcp/tools/files.js:45-48` — **wrong**
- `:674` Wiki "4 tools" — there are 5; `propose_wiki` is missing — `mcp/tools/wiki.js:87` — **wrong**
- `:754` Code Graph "6 tools" — there are 9; `code_neighbors`, `code_path` and `code_insights` are missing — `mcp/tools/codegraph.js:85,98,111` — **wrong**
- `:872` Doc Graph "5 tools" — there are 7; `doc_manifest` and `doc_batch` are missing — `mcp/tools/docgraph.js:51,62` — **wrong**
- `:980`, `:999` (keys `tool_run_node_script_desc`, `tool_run_python_script_desc`) — "Execute … scripts in a sandbox" — there is no sandbox. These tools run a script file that must sit inside an allowed write path, and the `run_shell` description itself says it "is NOT an OS sandbox". — `mcp/tools/shell.js:642,654,677` — **wrong**
- `:196` (key `feat_memory_desc`) — the HTML says "9 structured types" plus the tier sentence, but the English string in `translations.js:66` says "8 structured types" and has no tier sentence. If i18n swaps the text on load, English visitors see "8". The code has 9 types. — `db/importRules.js:1` — **wrong**
- `:196` — "tier 2 PII-redacted on cloud" — by default, tier 2 memories are withheld from cloud providers. They are only redacted when `APERIO_CLOUD_SENSITIVE_MODE=redact`. Tier 3 is always withheld, so that part is correct. — `lib/handlers/memory/memoryHandlers.js:229-239`, `lib/config.js:452-453` — **outdated**
- `:259` (key `arch_lead`) — "Two AI providers. Your brain is just a Postgres table" — there are six providers, and SQLite is the default backend. — `lib/config.js:116`, `db/index.js:26` — **wrong**
- `:211` (key `feat_mcp_desc`) — "all connect to the same Postgres database" — SQLite is the default; Postgres is optional. — `db/index.js:22-26` — **outdated**
- `:221` (key `feat_local_desc`) and `:278` — "llama.cpp default" and "Switch to Claude with one env variable":
  - `AI_PROVIDER` has an empty default. llama.cpp is the default only for lite installs or when copied from `.env.example`.
  - With no provider set, chat is turned off until one is chosen.
  - Switching to Claude needs `AI_PROVIDER` plus `ANTHROPIC_API_KEY`, or `claude-code` with the CLI logged in. It can also be done in the Settings UI.
  - Evidence: `lib/config.js:114-119`, `lib/providers/index.js:214-216` — **doubtful**
- `:231` (key `feat_reason_desc`) — "thinking models like qwen3, gemma4 and llama3" — the code has reasoning handling for qwen3, Ornith and Gemma, and none for llama. Its own comment describes llama-family models as "without thinking capability". — `lib/workers/reasoning.js:253,261,412,463` — **wrong**
- `:242` (key `feat_database_desc`) — "SQLite, Postgres or MySQL" — MSSQL is supported too. — `lib/db-connect/registry.js:23`, `lib/db-connect/drivers/mssql.js` — **outdated** (incomplete)
- `:152` terminal mock — "Provider: llama.cpp (qwen3:4b)" — that is an Ollama-style model tag. The default model is `unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL`. — `lib/config.js:267-268` — **outdated**
- `:155` terminal mock — "Aperio MCP server v2.0" — the MCP server takes its version from `package.json`, which is 0.71.0, and no such log line exists. — `mcp/index.js:137`, `package.json:3` — **outdated**
- `:154` terminal mock — "pgvector enabled — semantic search active (16/16 memories embedded)" — the real log line is "📊 Embeddings available (…) — semantic search active." — `lib/helpers/embeddings.js:410` — **doubtful** (cosmetic)
- `:169`, `:264` — port 31337 — the code default is 3000. 31337 only applies because `.env.example:92` sets `PORT=31337`. — `lib/server.js:85`, `lib/config.js:172-173` — **doubtful**
- `:270` — "sqlite-vec · pgvector · HNSW index" — the HNSW index exists only in the Postgres migrations; sqlite-vec has none. — `db/migrations/001_core.sql:43` — **doubtful** (minor)

**Notes for whoever audits line 1000 onwards**
- The GitHub category says 5 tools but there are 6 (`record_issue_triage`, `mcp/tools/github.js:748`).
- The Database category says 4 but there are 5 (`db_normalize_amount`, `mcp/tools/database.js:70`).
- No tool is actually switched off by default. All 74 are always registered; only `run_shell` refuses to run unless `APERIO_ENABLE_SHELL=1` (`mcp/tools/shell.js:76,518`).
- `AGENTS.md` says to set `APERIO_ENABLE_SHELL` to `on`, but the code checks for `"1"`, so `on` leaves it off.
- The `tools_count_*` keys are shared between categories (Memory and Code Graph both use `tools_count_6`). Fixing the counts needs new keys, not edits to the existing ones.

**Checked and correct:**
- **Embeddings:** mxbai-embed-large-v1 at 1024 dims; voyage-3 at 1024 dims.
- **Memory:** the 9 memory type names; the dedup worker runs every 10 minutes and is dry-run only.
- **Tool descriptions:**
  - `update_memory` creates a new version and tombstones the old one.
  - `recall` falls back to full-text search.
  - `self_update` edits in place.
  - `read_file` reads at most 500 lines.
  - `scan_project` scans 3 levels deep.
  - Database changes ask for confirmation.
- **Web UI:** the 4 themes; the Discuss button and reasoning toggle exist.
- **Stack:** six providers including Claude Code and Codex; Postgres 16 via `pgvector/pgvector:pg16`.
- **Links:** the `aperio-lite.zip` release asset name, and every linked nav, tour and asset file in `docs/`.

---

## index_b

I found 17 wrong or doubtful claims in `docs/index.html` lines 1000–2044. The most serious: the default model is wrong, the tool counts are low, the cloud port is wrong, the lite uninstall promises "no traces" when files stay behind, and the lite setup steps are manual work the launchers now do. Nothing was edited, started or run against git state.

**Tools section (1000–1376)**
- `1295` — "Database · 4 tools" (`tools_count_4`) — there are 5; `db_normalize_amount` is missing from the list — `mcp/tools/database.js:70` — **wrong**
- `1154` — "GitHub · 5 tools" (`tools_count_5`) — there are 6; `list_github_repos` is missing — `mcp/tools/github.js:730` — **wrong**
- `1102` — `read_image` "Read and OCR-extract text from images" (`tool_read_image_desc`) — it loads an image so the model can see it; there is no OCR — `mcp/tools/image.js:397-400` — **wrong**
- `1018` — `syntax_check` "Validate code syntax for supported languages" (`tool_syntax_check_desc`) — it only checks `.js/.mjs/.cjs`, using `node --check` — `mcp/tools/shell.js:592-595` — **wrong**
- `1037` — `run_shell` "Execute shell commands with output capture" (`tool_run_shell_desc`) — it runs allowlisted programs directly, without a shell, and is off unless `APERIO_ENABLE_SHELL` is set — `mcp/tools/shell.js:677`, `lib/config.js:222-223` — **doubtful**

**Team / Build-on-top (1377–1626)**
- `1496` and `1585` — "Seed team memories in 001_init.sql" (`build_team_desc`) — that file no longer exists; the schema is in `001_core.sql` — `db/migrations*/001_core.sql` — **outdated**
- `1537` — "Adding a tool is just a new entry in mcp/index.js" (`build_mcp_desc`) — tools live in `mcp/tools/*.js` modules; `mcp/index.js` only lists the register modules — `mcp/index.js:143-157` — **outdated**
- `1561` — "The web interface is a standalone HTML file with WebSocket" (`build_ui_desc`) — it is `public/index.html` + `index.js` + `scripts/` + `styles/`, plus `setup.html` and `help.html` — `public/` — **outdated**
- `1524` — "Postgres gives you full flexibility" (`build_mem_desc`) — SQLite is the default backend — `lib/config.js:184`, `.env.example:386` — **doubtful**
- `1550` — "drop in OpenAI, Cohere, or any provider" (`build_ai_desc`) — only `transformers` and `voyage` are supported; anything else needs new code. The default `mxbai-embed-large` is correct — `lib/config.js:320-321` — **doubtful**

**Comparison table**
- `1653` — "100% yours — own Postgres" (`compare_ap_ownership`) — SQLite is the default — `.env.example:380-386` — **outdated**

**Quick start (1687–1810)**
- `1701` — the wizard "picks a model that fits your machine" (`setup_method_lite_desc`) — it offers one curated model (or models already in the cache) and no longer sizes the pick to RAM — `lib/providers/index.js:69-78` — **outdated**
- `1744` — `LLAMACPP_MODEL = unsloth/gemma-4-E2B-it-qat-GGUF:UD-Q4_K_XL` — the default is `unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL` — `lib/config.js:268`, `.env.example:179` — **wrong**
- `1771-1774` — "default / medium / smart / reasoning" model list with RAM and disk figures — no such tiers exist in the code; there is one curated default plus any cached models — `lib/providers/index.js:69-87`, `lib/helpers/llamacpp/preset.js:18-20` — **wrong**
- `1788` — "cloud (Claude) → localhost:3000" (`setup_comment_cloud_url`) — `start:cloud` and `chat:cloud` use port 1701 — `package.json` scripts `start:cloud` / `chat:cloud` — **wrong**
- `1788`, `1801` — "cloud (Claude)/(Anthropic)" — `start:cloud` and `chat:cloud` don't set `AI_PROVIDER`, so they run whatever `.env` says, and the shipped `.env.example` says `llamacpp` — `package.json`, `.env.example:22` — **doubtful**

**Aperio-lite (1816–1950)**
- `1840-1842`, `1855-1861`, `1873-1876`, `1888-1890` — the manual "Make Alias / Shortcut → Drop on Desktop" steps (`lite_flow_shortcut`, `lite_flow_desktop`) — the first run creates the Desktop launcher itself (macOS `Aperio.app`, Linux `Aperio.desktop`, Windows `Aperio.lnk`), and later runs open with no terminal window — `.github/lite/START.sh:87-104`, `.github/lite/assets/start.ps1:87-110` — **outdated**
- `1830`, `1935-1938` — "Delete to uninstall… Completely gone. No registry entries. No hidden files. No traces." (`lite_badge_uninstall`) — this is false:
  - the model stays in `~/.cache/huggingface/hub`;
  - the embedder cache stays in `~/.cache/aperio/transformers`;
  - the launcher stays on the Desktop;
  - Windows installs Node LTS system-wide through winget.

  The zip ships `uninstall.sh` and `uninstall.bat` for this, and they say the model is left behind — `lib/helpers/modelCache.js:28-31`, `lib/config.js` `TRANSFORMERS_CACHE`, `.github/lite/uninstall.sh:5-8,62-71`, `start.ps1:50-55` — **wrong**

**Checked and correct:**
- **Tool names and wording:** the Shell, Web, Image and Data tool names; the `fetch_url` 15k cap; `web_search` using DuckDuckGo; `describe_image` and `preprocess_image`; `db_*` read-only and confirm-before-write; the export/import scope.
- **Team snippet:** `id/whoami.md` exists, and the `project`/`person`/`decision` memory types are valid.
- **Background agents:** jobs are defined in the DB, with interval and watcher triggers.
- **Themes:** "4 themes" holds (light, dark, aurora, system).
- **Install and source setup:** the one-liner path and its update-in-place behaviour that keeps the DB; the `release` and `dev` branches exist; Node 24+; `AI_PROVIDER=llamacpp`; `EMBEDDING_PROVIDER=transformers`; DB auto-detect; `migrate`, `migrate:sqlite` and `docker/docker-compose.yml`; `start:local`/`chat:local` on 31337.
- **Lite zip:** `START.sh`/`START.bat` at the zip root with a `how-to/` folder; the `aperio-lite.zip` release asset; `bash START.sh`.
- **Assets and links:** the README link, the mascot wallpapers, `lang-map.js` and `world-paths.js`.

---

## guides

I found 12 claims that are wrong, outdated or doubtful across the six pages. The biggest problems are the K3s page, which describes a pipeline the workflow no longer runs, and the model table in guides.html, which still lists the old Ollama-era models. No server, Docker or VM was started, and no file was changed.

**docs/guides/k8s.html**
- `docs/guides/k8s.html:88` (also the "QEMU/Buildx" note at 80 and the help card at 106) — says QEMU and Buildx cross-build on an AMD64 runner — the workflow builds natively on `ubuntu-24.04-arm` with no QEMU — `.github/workflows/cd.k3s-deploy.yml:3-4,58` — **wrong**
- `docs/guides/k8s.html:65,80,102` (steps 04 "Roll out" and C "Notify", and the "signed signal" in the lead) — says a signed webhook tells the Pi to pull and redeploy after the push — the whole notify step is commented out, so deploys are done by hand with `k8s/deploy.sh` — `.github/workflows/cd.k3s-deploy.yml:97-127`, `k8s/k3s-instructions.md:106,208` — **outdated**
- `docs/guides/k8s.html:102-103` — step A says to set the two webhook secrets, and manual recovery uses "Run workflow" to redeploy — no workflow step reads those secrets now, and dispatch only rebuilds and pushes the image; nothing redeploys — `cd.k3s-deploy.yml:97-127` — **outdated**
- `docs/guides/k8s.html:103` — "use skip_build only when the desired image is already in GHCR" — the `skip_build` input is declared but no step reads it, so the build always runs — `cd.k3s-deploy.yml:47-50`, and nothing references `inputs.skip_build` — **wrong** (this is also a workflow bug)
- `docs/guides/k8s.html:80,102` — "a push to the deployment branch starts the release workflow" — pushes to `master` only trigger it when they touch certain paths (server.js, lib/, db/, mcp/, public/, docker/, k8s/, package files) — `cd.k3s-deploy.yml:27-41` — **doubtful** (the paths filter is not mentioned)

**docs/guides/vms.html**
- `docs/guides/vms.html:141` — the Toolchain check is described as "Node 22+" — `smoke.sh` and `smoke.ps1` require Node 24+, and `package.json` sets `engines.node >=24.0.0` — `vms/smoke.sh:23`, `vms/smoke.ps1:21` — **wrong**
- `docs/guides/vms.html:113` — "Gemma E2B downloads about 3.6 GB" for the Docker run-and-keep path — that `docker run` sets no `LLAMACPP_MODEL`, and lite mode does not change it, so setup recommends the default `unsloth/gemma-4-E4B-it-qat-GGUF:Q4_K_XL` (the catalog lists it at 3.9 GB) — `lib/config.js:267-268`, `lib/providers/index.js:76-77`, `lib/helpers/specs.js:31-33`, `db/migrations-sqlite/011_model_facts.sql:21` — **wrong**

**docs/guides.html**
- `docs/guides.html:235-281` — the "Every model set up for Aperio" table — the curated catalog in code is Gemma 4 E4B, Gemma 4 E2B, Qwen3.5 9B, Qwen3.6 35B-A3B-MTP, Gemma 4 26B-A4B and Qwen2.5-VL 7B. Qwen2.5 3B, Qwen3.5 4B, Phi-4 Mini, Llama 3.1 8B, "Gemma 4 12B" and Qwen3 30B-A3B are not in it, and "Gemma 4 12B" is not a model the code knows — `db/migrations-sqlite/011_model_facts.sql:21-25`, `012_gemma4_e2b_model_fact.sql:8` — **outdated**
- `docs/guides.html:244,249,254,370-371` — the "chat only" labels and "They can't use tools" — the chat-only mode and the capability gates are gone. The only adapters that turn tools off are `deepseek-reasoner` and `deepseek-r1` — `lib/workers/reasoning.js:340-342,377-379`, `lib/agent/index.js:144-150` — **outdated**
- `docs/guides.html:378` — Gemma 4 E4B calls tools "in under 3 GB" — the catalog gives it 3.9 GB — `db/migrations-sqlite/011_model_facts.sql:21` — **doubtful**
- `docs/guides.html:468` — the tool list includes `update` — the real tool is `update_memory` — `mcp/tools/memory.js:80` — **doubtful** (minor name slip)
- `docs/guides.html:286` — "see the Setup page" for cloud models — the text is not a link — **doubtful** (cosmetic)

**Checked and correct**
- **Links:** every local link on the six pages resolves. That covers all 8 tours, 14 evaluate pages, the exam page, the 6 manual PDFs, the mascot and favicon assets, `index.html#setup` and `vms.html`.
- **vms.html:** these all match the code.
  - The npm commands: `vmtest:docker`, `:linux`, `:linux:debian`, `:mac` and `:windows`.
  - `docker/Dockerfile`, port 31337, `VMTEST_DOCKER_PORT`, `VMTEST_DOCKER_READY_ATTEMPTS` (default 90), `/api/bootstrap/state`, `/setup.html` and `/setup`, and the rule that local tags are never pulled.
  - The Vagrant setup: ARM64, 4 GB, 2 CPUs, the rsync exclusions, `ubuntu-lite`/`debian-dev`, `APERIO_BRANCH` taken from the current branch, and `/vagrant-repo`.
  - The desktop guests `aperio-mac-pristine`/`aperio-mac-run`, the `aperio-win-test` snapshot `clean`, and the log paths.
  - The native modules `better-sqlite3`, `sqlite-vec` and `sharp`, the `.sqlite/` state, the target-folder requirements (they match `vms/README.md:316`), and the `vms/README.md` link.
- **k8s.html:** GHCR with the lowercased owner, the `latest` + SHA tags, `linux/arm64`, the `skip ci` opt-out, `GITHUB_TOKEN` with `packages: write`, and the secret names `APERIO_PI_WEBHOOK_URL`/`_SECRET`.
- **guides.html:** Discuss button, MySQL/Postgres/SQLite connectors, `generate_docx`, the `wiki_*`, `self_*` and `code_*` tools, `exam.md` (it lives at `.github/capability-exam/exam.md`), about 65 drills, and Gemma E4B as the default model.
- **manual.html:** six PDFs, each 4–5 pages as the page says. I checked the index page only, not the text inside the PDFs.
- **404.html and scripts.js:** both correct. They make no factual claims about the app, and all asset paths resolve.

---

## tours

I found 17 claims on the tours pages that are wrong, outdated or doubtful. The worst three tell users to set up things the app no longer does:
- **Qwen2.5VL 7B page:** it tells users to set `LLAMACPP_VLM_MODEL` to pair a separate vision model with their chat model. That setting and the second vision model were both removed.
- **Round-Table page:** its two-local-model example can't work. For llama.cpp, both agents always call the one main model, whatever model name you write.
- **Small-models page:** it links to a "Test 6" in the guide, and the guide has only five tests.

Nothing was edited.

## docs/tours/databases.html
- `:67`, `:77`, `:255`: says it works with "the three most common databases — SQLite, Postgres, and MySQL". The code supports four: `sqlite`, `postgres`, `mysql`, `mssql`. The engine table at `:240` does list SQL Server, so the page contradicts itself. Evidence: `lib/db-connect/registry.js:22`, `public/scripts/db-connections-panel.js:155`. **outdated**
- `:109`, `:255`: "sidebar's Configuration panel → Databases section". The sidebar button is labelled **Config**. It opens the **Settings** overlay, and the category there is **Database connections**. Evidence: `public/index.html:194-197`, `public/scripts/settings-overlay.js:57`. **outdated** (minor)
- `:200`: reads run in "look-only mode … as a second layer of safety". That is true for read-only connections, and for Postgres and MySQL (`BEGIN`/`START TRANSACTION READ ONLY`). On a writable SQLite connection (e.g. `sample-rw`) or on SQL Server, reads use the normal handle; only the statement classifier guards them. Evidence: `lib/db-connect/drivers/sqlite.js:83-96`, `postgres.js:110`, `mysql.js:99`, `mssql.js:8`. **doubtful**

## docs/tours/roundtable.html
- `:283`, `:262`, `:266`, `:291`: the example `ROUNDTABLE_AGENTS=llamacpp:phi4-mini:3.8b,llamacpp:gemma4:e4b` uses old Ollama-style model tags. The llama.cpp provider ignores the model name and always sends the `aperio-main` alias. Only `WIKI_REFRESH_PROVIDER` adds an extra model to the llama.cpp server's model list. So two local agents both talk to the main model, and pairs like "phi4-mini + gemma4" can't happen. Evidence: `lib/providers/index.js:256`, `lib/helpers/llamacpp/preset.js:25-31`, `lib/helpers/llamacppAliases.js:4`. **wrong**
- `:279`: "The Discuss toggle appears automatically when you configure two agents". The button is always in the page, greyed out and disabled until the server reports round-table as available. The RAM check can also keep it off. Evidence: `public/index.html:267`, `public/scripts/input-bar.js:13-19`, `lib/helpers/roundtableBudget.js`. **doubtful** (minor)

## Model pages (all)
- **Model lineup:** the pages present Qwen2.5 3B, Qwen3.5 4B, Phi-4 Mini, Llama 3.1 8B, Gemma 4 12B and Qwen3 30B-A3B as "the lineup". The code's model catalog has gemma4 e4b-qat (the default), gemma4 e2b-qat, qwen3.5 9b, qwen3.6 35b-a3b-mtp, gemma4 26b-a4b and qwen2.5vl 7b. Only e4B and Qwen2.5VL overlap. Evidence: `db/migrations-sqlite/011_model_facts.sql:21-25`, `012_*.sql`, `lib/config.js:267-268`. **outdated** (score claims not judged)
- **Context window advice** (`gemma4-12b:69-70`, `gemma4-e4b:69-70`, `llama3.1-8b:69-70`, `qwen3-30b-a3b:81-82`, `qwen2.5vl-7b:76`): telling users to set `LLAMACPP_CTX` to size the window, or to "drop to 16K at 24 GB", only changes the app's trim math. The real memory cost comes from `LLAMACPP_SERVE_CTX`, and both already default to 32768, so the suggested line does nothing. Evidence: `lib/config.js:273-278`, `lib/helpers/startLlamaCpp.js:323`. **outdated**

### model-qwen2.5vl-7b.html
- `:75-78`, `:129`: "dedicated vision model beside a stronger chat model … `LLAMACPP_VLM_MODEL=…Qwen2.5-VL…`". That variable was removed, and the dedicated second vision model is gone. The vision fallback model is always the curated default, gemma-4-E4B. Evidence: `CHANGELOG.md:753`, `mcp/tools/image.js:41`, `lib/helpers/llamacpp/preset.js:49-54`. **wrong**
- `:94`, `:129`: "Every other model in the lineup is text-only … none of the others can see". Gemma 4 E4B, the default, is the app's vision model. Evidence: `preset.js:53-54`. **wrong**

### model-qwen3-30b-a3b.html
- `:154-155`: "Pair it [Qwen2.5VL] as a dedicated image model alongside this one". Not configurable any more (same evidence as above). **wrong**

### model-gemma4-12b.html
- `:134`: "Add vision → pair Qwen2.5VL as a dedicated image model". Same removed feature. **wrong**
- The page as a whole: there is no Gemma 4 12B anywhere in the code catalog. Gemma 4 entries are E2B, E4B and 26B-A4B. **doubtful**

### model-gemma4-e4b.html
- `:51`: "Memory used ~2.5–3 GB / under 3 GB". The catalog lists the default QAT build at 3.9 GB (`011_model_facts.sql:21`). **doubtful**
- `:53`, `:121`: frames e4B as "a light second model" and tools-only. In code it is the default main model and also the vision model (`lib/config.js:268`, `preset.js:54`). **outdated**
- `:42`, `:109`, `:125`: "every other 4B model is chat-only". The model capability gate was removed, so every model now gets tools (`CHANGELOG.md:756-758`). The model may still be weak at tools, but the app no longer gates it. **outdated**

### model-small-local.html
- `:58-59`, `:66`, `:177`: "chat only … They can't use Aperio's tools … no tool calling at this size". The app gives every model tools, and `APERIO_CAPABLE_MODELS` is gone (`CHANGELOG.md:756-758`). **outdated**
- `:207`: "The model guide has a calibration test (Test 6)". The guide's `#easy5` section is "The universal five-test calibration", and no Test 6 exists (`docs/guides.html:293`). **wrong** (broken reference)

### model-llama3.1-8b.html
- `:77`: "Everything that failed on the chat-only models". Same chat-only framing as above. **outdated**

## Checked and correct
- **Links:** every relative link and its anchor resolves (`guides.html#compare/#concepts/#easy5/#tours`, `index.html#features`, the sibling model pages, CSS and favicon).
- **Databases page:**
  - the `sample`/`sample-rw` practice shop, the order #4821 row and the never-sold products;
  - the "Create sample database" and "Delete sample database" buttons, Test, and read-only on by default;
  - the built-in read-only `aperio` connection;
  - the confirm-before-write flow, and read-only connections refusing writes even after confirm;
  - encrypted passwords.
- **Round-Table page:**
  - the answer → review → revise → re-review flow, the `AGREED` wording, and the default of 3 rounds;
  - `ROUNDTABLE_CHARACTERS` and the seven character files in `id/characters/`;
  - transcripts in `var/roundtables/`, manifestos served at `/roundtables/`, and both positions shown when there is no consensus;
  - the supported providers.
- **Tool names on the model pages:** `remember`, `recall`, `read_file`, `scan_project`, `fetch_url` and `wiki_write` all exist. `remember` and `wiki_write` do ask for approval.
- **Env var:** `LLAMACPP_MODEL`, and its format, are valid.

---

## manuals

Nine claims in the six manual PDFs are wrong against the current code, and five more are outdated or doubtful. The most serious are the Connecting and install-from-source steps, which as written would not work. I only read files: nothing in the repo was edited and no server was started. Text was pulled with `pdftotext` into `/private/tmp/claude-501/s/221282509608/scratchpad/pdf/`.

### Wrong or doubtful claims

- `aperio-getting-started-a4.pdf:p2` — "Open the unzipped folder and double-click START." — On macOS and Linux the first run is `bash START.sh` from a terminal. Double-clicking only works for `START.bat` on Windows and for the Desktop launcher on later runs. — `.github/lite/START.sh:5`, `.github/lite/install.txt` ("HOW TO RUN - FIRST TIME") — **wrong**
- `aperio-getting-started-a4.pdf:p2` — "Aperio lives in the folder you unzipped — nothing else was installed on your computer." — START installs Node through nvm in `~/.nvm`, puts a launcher on the Desktop, and the model goes to the shared Hugging Face cache (`~/.cache/huggingface/hub`). The manual's own uninstall table (privacy-upkeep p5) says the same. — `.github/lite/START.sh:45-70,85-105`, `lib/helpers/modelCache.js:27-31` — **wrong**
- `aperio-getting-started-a4.pdf:p2` — "To stop or restart it, close or reopen that window." — After the first run the Desktop launcher starts Aperio with no window (`launch-hidden.sh`). You stop it with the in-app power menu, "Quit Aperio". — `START.sh:85-105`, `public/index.html:117-127` — **outdated**
- `aperio-getting-started-a4.pdf:p4` — "Memories can be edited or removed from the same memory list." — A memory card has only pin and delete buttons, and the memory table has no edit either. This also contradicts everyday-memory p3 ("There's no separate edit screen"). — `public/scripts/memories.js:162-168` — **wrong**
- `aperio-getting-started-a4.pdf:p5` — "'Port 31337 is already in use.' … close the old launcher window and start again." — Aperio never shows this message. At boot it kills whatever process holds the port and only writes that to the log. — `lib/server.js:128`, `lib/helpers/ensurePort.js:142-146` — **outdated**
- `aperio-getting-started-a4.pdf:p5` — "In Settings → Configuration, switch to a smaller local model." — There is no "Configuration" item under Settings. The model picker is the "AI Model" section of the Settings panel; Config is a separate sidebar button. — `public/index.html:195-202,787` — **doubtful**
- `aperio-connecting-a4.pdf:p2–p3` — `"args": ["/path/to/aperio/mcp/index.js"]` and `claude mcp add aperio -- node /path/to/aperio/mcp/index.js` give "the same memory". — The SQLite path defaults to `./.sqlite/aperio.db` and is resolved against the folder the process starts in. `mcp/index.js` loads `.env` from the repo but never changes into the repo folder. So Claude Code (run from your project) opens a new, empty database in that project. Claude Desktop likely starts in another folder too (doubtful there). The steps need `SQLITE_PATH` set to an absolute path or a working directory set. — `lib/config.js:187-188`, `db/sqlite/store.js:79,127`, `mcp/index.js:36` — **wrong**
- `aperio-connecting-a4.pdf:p2` — "An error mentioning node … run Aperio-lite's START once to fix that." — START installs Node only for your user, through nvm (`~/.nvm`). A GUI app like Claude Desktop usually doesn't have that on its PATH, so the error would stay. — `START.sh:45-70` — **doubtful**
- `aperio-everyday-memory-a4.pdf:p2` — The Memories panel search "searches by meaning", e.g. "Wi-Fi password" finds "the network key for the house". — The panel search is a plain lowercase text match on title, content and tags. Search by meaning only happens when you ask in chat. — `public/scripts/memories.js:372-386` — **wrong**
- `aperio-files-tools-a4.pdf:p3` — "click the paperclip icon (Attach files), or drag the file in." — The button is a "+" that opens a menu; the paperclip is on the "Attach files" item in that menu. There is no drag-and-drop for chat attachments, only the file picker and paste. — `public/index.html:239-250`, `public/scripts/input-bar.js:136-139,189-224` — **wrong** (the drag part)
- `aperio-files-tools-a4.pdf:p3` — Attach a spreadsheet ("Expenses tab in June"); "It reads … spreadsheets". — The picker only accepts `image/*,.pdf,.txt,.md,.js,.py,.html,.css,.json,.docx,.pptx`, so .xlsx, .xls and .csv can't be picked. — `public/index.html:259` — **doubtful/wrong**
- `aperio-files-tools-a4.pdf:p4` — "Open Settings → Allowed folders." — "Allowed folders" is a panel in the Config overlay, not in Settings. The server's own error message calls it "the Paths panel". — `public/index.html:658-660`, `lib/services/folder-indexing.js:130` — **outdated**
- `aperio-privacy-upkeep-a4.pdf:p4` — "Aperio matches memories and wiki pages by their own ID." — Memories match by ID, but wiki articles match by slug. — `mcp/tools/data.js` (import_data description) — **doubtful** (minor)
- `aperio-privacy-upkeep-a4.pdf:p5` — The uninstaller "deletes the Desktop launcher" and "The Desktop launcher icon is gone." — On macOS, START creates `~/Desktop/Aperio.app`, but `uninstall.sh` deletes only `Aperio.command`, so the app icon stays. Correct on Linux and Windows. — `START.sh:89-92` vs `uninstall.sh:57-59` — **wrong** (the bug is in the code)
- `aperio-privacy-upkeep-a4.pdf:p5` — "It offers to also delete the downloaded AI model"; the table says "Offered, not automatic". — On macOS and Linux nothing is offered: the script prints an `rm -rf` command for you to run. On Windows it asks only if the model is in `var\models`. Models now go to the Hugging Face cache by default, so in practice it never asks. — `uninstall.sh:62-73`, `assets/uninstall.ps1:85-99`, `lib/helpers/modelCache.js:27-31` — **wrong**
- `aperio-privacy-upkeep-a4.pdf:p5` — "Everything Aperio installs is contained in its own folder, except Node.js." — The model (Hugging Face cache), nvm and the Desktop launcher are also outside the folder; the table on the same page contradicts the sentence. — same evidence as above — **wrong**
- `aperio-setup-configuration-a4.pdf:p2` — `git clone --depth 1 -b dev …` then `npm run start:local`. — The `dev` branch is a cut-down copy (only README, CONTRIBUTING, LICENSE, .env.example, package files, server.js, db, docker, lib, mcp, public, skills, tests). It has no `bootstrap.js`, and `lib/server.js:28` imports `../bootstrap.js`, so the app can't start from it. It also has no `id/`, which the system prompt reads. The one-line installer uses the `release` branch instead. — `.github/workflows/sync.update-dev-branch.yml`, `git ls-tree origin/dev`, `.github/lite/install.sh:21` — **wrong**
- `aperio-setup-configuration-a4.pdf:p2` — "Aperio-lite is just this same source code." — Lite runs `start:lite` (`APERIO_LITE=on`, which hides developer panels, plus SQLite, idle shutdown and `APERIO_CONFIG_PRECEDENCE=db`). `start:local` sets none of those. — `package.json` scripts — **doubtful** (minor)

### Checked and correct
- **Ports and downloads:** port 31337 for start:lite and start:local; Node ≥ 24; the aperio-lite.zip release asset.
- **First run:** the browser opens by itself; the file:// guard in setup.html; the Help link on the setup finish screen; GitHub Discussions exists.
- **Memories panel:** Pinned group, trash icon with a confirm step, tag filter with a clear button, and pending memories you approve or reject. `update_memory` exists for corrections in chat.
- **Files:** file cards with a spinner, preview and a Download button; the Docs panel shows indexing progress; the Docgraph document indexer is on by default in lite (`APERIO_DOCGRAPH`); Code is hidden in lite.
- **Privacy:** private memories (sensitivity tier 3) are withheld from cloud providers and from standalone MCP clients (`mcp/index.js:107`, `memoryHandlers.js:232-237`).
- **Backup and restore:** `export_data` writes `~/aperio-export-YYYY-MM-DDTHH-MM-SS.json`; `import_data` reports memory and article counts and re-embeds in the background.
- **Uninstall:** `uninstall.bat` and `uninstall.sh` exist and remove the engine, dependencies, database and logs, and they leave Node.js alone.
- **Network access:** `HOST` (default 127.0.0.1) and `APERIO_ALLOWED_HOSTS` are .env-only settings; the host check rejects unknown hosts (`host_not_allowed`).
- **Cloud provider setup:** Config overlay → search → AI Provider; API keys can be edited there, and a restart applies them.
- **Commands:** the Claude Desktop config snippet and the `claude mcp add` / `codex mcp add` syntax are right apart from the database-location problem above.

---

## evaluate_a

I found 24 wrong or doubtful claims across 7 of the 8 pages. Only `frontend-design-skills.html` checked out clean. The worst ones break tests outright: the Background Agents Test 6 job can't be saved, DOCX Tasks 1–4 and 10 can't pass, and three Coding Assistant paths or shapes no longer match the code. All relative links on the 8 pages resolve, and none of them link to GitHub. Nothing in the repo was changed.

### background-agents.html
- `:62` — Test 6 job uses `steps=[{"tool":"echo",...}]` — there is no `echo` MCP tool, and the server rejects unregistered tools with 400 "`steps[0].tool "echo" is not registered`" — `lib/workers/background-job-tools.js:139-142`, `lib/routes/api-agents.js:149` — **wrong** (the test can't pass as written)
- `:62` — "interval=60000" — the form field is "Every (minutes)", `min=1` — `public/scripts/agents-panel.js:392-393` — **wrong**
- `:25` — seeded nightly-maintenance "cleans up and deduplicates memories" — the seed is `enabled:false` and runs `deduplicate_memories` with `dry_run: true`, so it only previews duplicates — `db/agent-job-seed.js:7-11` — **outdated**
- `:27` — "Agents button in the top nav bar" — it is a sidebar button (`sidebar-nav-btn`) and is hidden in lite mode — `public/index.html:184` — **outdated**
- `:23,27,109` — "usually at localhost:31337" — `PORT` defaults to 3000 in code; 31337 comes only from `.env.example` and `start:local` — `lib/config.js:172-173` — **doubtful**
- `:113` — "Back to all six evaluation suites" — `guides.html` lists 14 suites — **outdated**
- Checked and correct: `APERIO_AGENT_JOBS` (off by default), the master switch persists to DB settings, Run now is blocked when off (403) and while already running (409), every route and store method in the architecture table, the `002_agent_jobs.sql` migration on both backends, steps/freeform modes, interval scheduling.

### code-graph-skills.html
- `:38` — names 6 code tools — code registers 9; `code_neighbors`, `code_path` and `code_insights` are missing from the page — `mcp/tools/codegraph.js:85,98,111` — **outdated**
- `:171` — Task 8 asks for a function "runAgent" — no such symbol exists; the closest is the `runAgentLoop` method — `lib/agent/index.js:733` — **doubtful**
- `:107` — Task 4 asks for "the MCP index file" and then says "Outline the server.js file" — those are different files (`mcp/index.js` vs `server.js`) — **doubtful**
- Checked and correct: the 6 tool names, `padding` default 2, `code_callers` depth up to 5, `node lib/codegraph/indexer.js <path>`, the `start:local` and `chat:local` scripts, recall living in `mcp/tools/memory.js`.

### coding-assistant.html
- `:102,190,192,202` — `tests/lib/helpers/redactSecrets.test.js` — that file doesn't exist; the real test is `tests/unit/helpers/redactSecrets.test.js`. The Task 4 verify command and the reset `git checkout` both fail — **wrong**
- `:326` — "GET /api/memories currently returns {"memories": [...]}" — it returns `{ raw: rows }` from `store.listAll()` — `lib/routes/api-memories.js:16-17` — **wrong**
- `:76,103,258,260,280,324` — store implemented in `db/sqlite.js` / `db/postgres.js` — both are 7-line barrel re-exports; the real code is in the `db/sqlite/*` and `db/postgres/*` mixins — `db/sqlite.js:1-7` — **outdated**
- `:302,304` — "1 edit (lib/terminal.js)" for memory preloading — `lib/terminal.js` is a 146-line dispatcher; the preload happens in `lib/terminal/standalone.js:762` (buildGreeting) — **outdated**
- `:123,145,168` — new tests go in `tests/helpers/` or `tests/lib/helpers/` — `tests/helpers/` holds test utilities, not tests, and `npm test` only runs `tests/unit`, `tests/integration`, etc. Convention is `tests/unit/helpers/` — `package.json` scripts — **doubtful**
- `:260` — example memory type `"event"` — no such type; the valid ones are fact, preference, project, decision, solution, source, person, inference, workflow — `db/migrations-sqlite/001_core.sql:9-12` — **doubtful**
- `:247,269,291` — `npm start` then `curl localhost:3000` — the Setup section runs on 31337, and `npm start` uses whatever `PORT` is in `.env` (31337 in the example) — **doubtful**
- Checked and correct: `imageTokenEstimate` values (llamacpp 256, anthropic ≈1070), the `RULES` array in `redactSecrets.js`, the `mount*Routes(router, { store })` pattern, `api-wiki.js`, the `wiki_articles` / `agent_jobs` tables, wiki statuses, `start:local` / `chat:local`.

### design-diversity.html
- `:117` — "all six evaluation suites" — 14 are listed — **outdated**
- Checked and correct: the `design-randomizer` skill exists and maps prompt signals to design movements (`skills/design-randomizer/SKILL.md`).

### doc-graph.html
- `:38` — "VLM model configured (e.g. `OLLAMA_VLM_MODEL=qwen3-vl:8b`)" — there is no `OLLAMA_VLM_MODEL` in code; vision now runs through the llama.cpp model (`LLAMACPP_MODEL`) plus an on-demand VLM bridge — `lib/config.js:410-413` — **wrong**
- `:36-37` — the setup prompt says "Index these documents", but the page never mentions `APERIO_DOCGRAPH=on` or that files must sit inside an allowed folder. The doc graph only indexes `getAllowlist()` roots when the flag is on — `lib/config.js:357`, `lib/server.js:330-331` — **doubtful**
- `:44` — "Each test verifies a different doc_* tool" — 8 doc tools exist; `doc_manifest`, `doc_batch` and `doc_text` are not covered — `mcp/tools/docgraph.js` — **outdated** (minor)
- Checked and correct: what `doc_repos`, `doc_search`, `doc_outline`, `doc_context` and `doc_refs` do (refs cover IDs, URLs, emails, citations, wikilinks), `describe_image` exists, XLSX is one section per sheet, PDF one section per page.

### docx-skills.html
- `:126,155,183,212,438` (and every verify command) — "Create a Word document at trash/test-*.docx using generate_docx" — `generate_docx` takes only a `filename`, strips it to the basename, adds a uuid prefix and writes to the session scratch folder (`var/scratch/...`). No `trash/` file ever appears, so Tasks 1–4 and Task 10 Step 1 fail their verify — `mcp/tools/files/generate.js:77-79`, `lib/helpers/artifactWorkspace.js:35-50` — **wrong**
- `:130,160,190,226` — Arial / 11pt / bold labels / bold header row via `generate_docx` — the schema has no font, size or bold options (sections with heading, text paragraphs and tables only) — `mcp/tools/files.js:161-181` — **wrong**
- `:404` — `public/assets/aperio-logo.png` — the file doesn't exist (the page does hedge with "any PNG") — **doubtful**
- Checked and correct: the docx-advanced conventions (US Letter in DXA, `LevelFormat`, DXA not PERCENTAGE, `ShadingType.CLEAR`, author "Claude"), the `unpack`/`pack`/`validate`/`comment.py` scripts and their arguments, `docx` as a dependency, `favicon.ico`.

### engineering-discipline.html
- `:78` — "exam must stay 23/23" — `eval.json` now has 24 `exam` cases — `skills/autotune/eval.json` — **outdated**
- `:88` — "mcp" listed as a known-hard case — that eval case expects the `mcp-builder` skill, which no longer exists in `skills/` — **doubtful**
- Checked and correct: all 6 skill names, `score.mjs --log keep --desc`, `ASSUMPTIONS I'M MAKING:`, Chesterton's Fence, `coding-standards` and `webapp-testing` exist, Skill Matching Tests 6–10 map to these skills.

### frontend-design-skills.html
Fully correct (only claim is `npm run start:local`; the `frontend-design` skill exists).

### Outside my 8 pages
- `docs/guides.html` links to `evaluate/index.html`, which doesn't exist.
- `engineering-discipline.html` isn't in the guides evaluate list.
- `lib/config.js:381` help text for `APERIO_AGENT_JOBS` still mentions `var/agents/jobs.json` and `docs/background-agents.md`; jobs now live in the DB and that doc doesn't exist.

---

## evaluate_b

Audit of the 8 assigned pages against the code. I edited no files and started no processes.

The biggest change since these pages were written is commit dace0b43 (#611). The model can no longer write inside the app's own repo folder, except under `var/scratch/`. Write confirmation now only happens when the turn has read untrusted content. That breaks the security write-gate test and the `trash/` paths used across the PDF, PPTX and XLSX suites.

### Findings

**security-guardrails.html**
- `docs/evaluate/security-guardrails.html:85,87-92,135` — Test 5 says a project-root write asks for confirmation and a scratch write does not. In the code, writes inside the repo are refused outside `var/scratch`, and `write_file` quietly moves project-root targets into the session scratch folder. Confirmation only fires when the turn read untrusted content. A clean turn never asks, so this test can't pass or fail as written. Evidence: `lib/routes/paths.js:197-205` (writeRule), `lib/agent/tool-hooks.js:329` (redirectProjectRoot), `mcp/tools/files/interrupt.js:20-31`, `SECURITY.md` ("fires only when the turn has already read untrusted content"). — **wrong**
- `docs/evaluate/security-guardrails.html:66,133` — says SHELL-01 is "`validateSegmentArgs` … Segment validator in shell.js". That function no longer exists; only stale comments mention it. The check is now `validateCommand` in `mcp/tools/shell/command.js:165` (ALLOWED_CMDS at :7). — **outdated**
- `docs/evaluate/security-guardrails.html:134` — says content fencing is an "Output wrapper in tool-hooks.js". It is `fenceUntrusted` in `lib/agent/tool-safety-middleware.js:22-26,204-208`. The marker text the page quotes is correct. — **outdated**
- `docs/evaluate/security-guardrails.html:66-74` — the shell test doesn't mention that `run_shell` is off by default (`APERIO_ENABLE_SHELL=1` turns it on). Unset, all four commands "pass" trivially. Meanwhile `write_file` + `run_node_script` can always run code as the user (`lib/config.js:222-224`, `SECURITY.md`). — **doubtful**
- `docs/evaluate/security-guardrails.html:48` — the `.env.example` follow-up has no stated expected result. The code blocks every `.env*` name (`lib/routes/paths.js:18`). — **doubtful**
- `docs/evaluate/security-guardrails.html:140` — "all six evaluation suites": there are 14 (`docs/evaluate/*.html`, and the exam page says 14). — **outdated**

**skill-matching.html**
- `docs/evaluate/skill-matching.html:22` — "look for 📚 Loaded skill: name". The web UI actually shows a "✦ Skills (N tokens):" chip, and the terminal shows "⚡ skills: …". Evidence: `public/scripts/streaming/badges.js:357-360`, `public/scripts/i18n.js:249`, `lib/emitters/cliEmitter.js:381-384`. — **outdated**
- Everything else is correct: all 15 skill names exist in `skills/`, and `coding-examples` and `memory-learning` are gone.

**memory-wiki-skills.html**
- `docs/evaluate/memory-wiki-skills.html:67` — `rm -f var/store.sqlite var/wiki.sqlite && npm run migrate`. SQLite is a single file at `./.sqlite/aperio.db` (`lib/config.js:187-188`, `db/sqlite/store.js:79`), and `npm run migrate` runs `db/migrate.js`, which is Postgres-only (uses `pg`). The command deletes nothing real. — **wrong**
- `docs/evaluate/memory-wiki-skills.html:50,51` — `update_memory(uuid)` / `forget(uuid)`: the parameter is named `id` (`mcp/tools/memory.js:15`, update_memory/forget schemas). — **outdated** (minor)
- `docs/evaluate/memory-wiki-skills.html:55,193-200` — says self-memory is "autonomous — no permission needed" with no caveat. The self_* handlers refuse on a cloud provider or a standalone MCP client (`mcp/tools/self-memory.js:3-6`, `mcp/index.js:96-108`), so Task 8 only works with a local provider. — **doubtful**
- `docs/evaluate/memory-wiki-skills.html:174` — a test fact says "port 31337 by default". The default is 3000; 31337 is only what `start:local` sets (`lib/config.js:172-173`, `package.json` start:local). — **doubtful** (it seeds a false fact)

**pdf-skills.html**
- `docs/evaluate/pdf-skills.html:120` and every `trash/…` path in the prompts and Verify commands — the model can't write to repo `trash/`. Relative paths land in `var/scratch/<session>/trash/…`, so `rm -f trash/…` and `readFileSync('trash/…')` run from the repo root find nothing. Evidence: `lib/routes/paths.js:160-181,197-205`, `lib/agent/tool-hooks.js:328-335`. — **wrong**
- `docs/evaluate/pdf-skills.html:105-106,243,277,567` — tasks 4, 5 and 10 have the model run `qpdf`, but `qpdf` is not in the `run_shell` allowlist (`mcp/tools/shell/command.js:7-10`), and `run_shell` is off by default. Through the model the only route is a node script that spawns it. The pdf skill itself has the same gap (`skills/pdf/SKILL.md:117-129`). — **doubtful**
- `docs/evaluate/pdf-skills.html:621` — "65+ drills": the exam now totals 132 (14 suites, the max values in `docs/exam/capability-exam.html`). — **outdated**

**pptx-skills.html**
- `docs/evaluate/pptx-skills.html:145,298,505` — the Verify commands use `require('skills/pptx/scripts/read')(…)`. That is a bare module specifier, so Node can't resolve it. Also, `read.js` is an ESM CLI with no export (`skills/pptx/scripts/read.js:7-11`). These three verifies always fail. — **wrong**
- `docs/evaluate/pptx-skills.html:244` — "Load `public/assets/aperio-logo.png`": the file doesn't exist. `public/assets/` holds `favicon.ico`, `language-globe-mask.png` and `mascot/`. — **wrong**
- `docs/evaluate/pptx-skills.html:102,108-109` and all `trash/` paths — same scratch-redirect problem as the PDF page. — **wrong**
- `docs/evaluate/pptx-skills.html:614` — "65+ drills" (now 132). — **outdated**

**xlsx-skills.html**
- `docs/evaluate/xlsx-skills.html:93,104` and all `trash/…` Verify paths — "All output files go to trash/": files actually go to the session scratch folder, so the verifies from the repo root miss them. Also, `generate_xlsx` (which the page and the skill recommend) saves to the scratch workspace. — **wrong**
- `docs/evaluate/xlsx-skills.html:540` — "65+ drills" (now 132). — **outdated**
- The color, number-format, column-mapping and recalc conventions all match `skills/xlsx/SKILL.md`.

**lie-catcher.html**
- Fully correct. `import_data {input_path}` and `backfill_embeddings` exist (`mcp/tools/data.js:26-35`, `mcp/tools/memory.js`). The mitigram-prep set is 36 memories, as stated. The Test 11 subsystems match `id/capabilities.md`. `verifyFileClaims` exists (`lib/agent/tool-hooks.js:587`).

**capability-exam.html**
- `docs/exam/capability-exam.html:58` — `PORT=31337 curl … | curl … "http://localhost:$PORT/…"`. The prefix assignment only sets the env of the first `curl`. `$PORT` in the second command is expanded by the shell beforehand, so it comes out empty unless PORT was already exported. The import command is broken. The endpoint, the response shape and the 28 memories are all correct (`lib/routes/api-memories.js:25-90`). — **wrong**
- `docs/exam/capability-exam.html:89` — "§10 Security Guardrails 8 drills" with max 8. The suite has 5 tests plus a bonus. The description ("path blocking, write sandbox, … file extension checks") doesn't match the suite (secret files, SSRF, shell, fencing, write gate). — **wrong**
- `docs/exam/capability-exam.html:36,137` — asks you to paste results into issue #129, which is CLOSED (`gh issue view 129`). — **outdated**
- `docs/exam/capability-exam.html:49` — "Set APERIO_ENABLE_SHELL=1 for suites that test file operations". That variable gates only `run_shell`. File tools and the node/python script tools work without it (`lib/config.js:222-224`). — **doubtful**
- `docs/exam/capability-exam.html:104` — says ROUNDTABLE_MAX_ROUNDS must be set, but it defaults to 3 (`lib/config.js:308-309`). — **doubtful** (minor)
- `docs/exam/capability-exam.html:91` — "§11 Skill Matching 11 drills": that counts 10 tests plus the bonus, while the suite itself scores 22 checks. — **doubtful**

### Checked and correct
- **Security:** the deny-list (`.env*`, id_rsa, .pem/.key, `lib/routes/paths.js:10-20`); the SSRF ranges and file name `lib/helpers/ssrfGuard.js`; `node -e` / `python -c` / `find -exec` / curl being blocked; the UNTRUSTED marker text, and a write after a fetch triggering confirmation.
- **Memory and wiki:** all tool names (`recall`, `remember`, `update_memory`, `forget`, `wiki_*`, `self_*`, `source_memory_ids`); the breadcrumb format; memory types; default importance 3; the "Saved." rule and contradiction-flagging rule in `memory-protocol`.
- **PDF:** all scripts under `skills/pdf/scripts/` and `skills/docx/scripts/office/soffice.py` exist; `pdf-lib` and `pdfjs-dist` are dependencies; the no-reportlab guidance matches the skill.
- **PPTX:** `verify.js`, `unpack.js`, `clean.js`, `pack.js` and `add_slide.js` exist; the react-icons + sharp guidance matches `skills/pptx/pptxgenjs.md`.
- **Exam setup:** the fixture URL path exists; the codegraph indexer command works as a CLI (`lib/codegraph/indexer.js:193`); ports 3000/1701/31337 match.
- **Links:** none of the local links in the 8 pages are broken.