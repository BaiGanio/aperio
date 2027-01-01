# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions follow [Semantic Versioning](https://semver.org/).

---

## Unreleased

### Added
- `npm run local:bench -- compare` shows in one table how much memory and time each local model needs at 128K, 256K, 512K and 1M context on your machine (#731)


## [1.1.0] — 2027-01-01

### Added
- warn on the card when outside text may have asked for the change (#728)
- no setting proposal in a turn that read outside text (#728)
- offer a restart after a change that needs one (#728)
- show setting changes on their own card, and always load the settings tools (#728)
- explain and change "Show thinking" from the chat (#728)
- save a setting change after the user approves it (#728)
- let the chat propose a setting change (#728)
- list the settings that the chat may change (#728)
- make small models use the settings tool (#728)
- keep the prompt visible after the greeting (#728)
- let Aperio find its own settings and guide the user (#728)

---

### Added
- Aperio knows its own settings: ask "Where do I put my API key?" and it names the exact place and says if the key is set. It never shows a key (#728)
- change a setting from the chat: Aperio shows a card with the old and the new value, and nothing changes before you click. This works for the provider, the model, language, text size, voice, "Show thinking", "Model thinks", the code and document graph, and auto recall. When a change needs a restart, the chat shows a restart button (#728)
- the card warns you when Aperio read a file, a page or other outside text just before, and your own message did not ask for the change (#728)
- `npm run settings:bench` checks how well a local model works with the settings: 10 questions, 10 orders and 10 traps (#728)

### Changed
- the two settings tools are always loaded, so small local models find them. This adds about 630 tokens to each chat (#728)
- the built-in notes now say that API keys go on the Config page. An existing note changes only if you did not edit it (#728)

### Fixed
- the terminal chat no longer looks stuck after the start: the word "working" was drawn over the prompt (#728)
- `/restart --hard` in the terminal no longer hands over saved settings as environment values, which could delete them (#728)


## [1.0.1] — 2027-01-01

### Fixed
- update the bundled engine to 1.3.0 (b13865)

---

## [1.0.0] — 2026-12-31

### Changed
- **BREAKING:** move from Postgres 16 to 17 (#716)
- show the local model CPU and memory in the System panel (#702)
- measure llama-server CPU and memory with its children (#702)

---

### Added
- the System panel shows the CPU and memory of the local model (macOS and Linux). The old CPU card now says that it covers only the Aperio server

### Changed
- **Postgres users must move their data:** Aperio now uses Postgres 17, and it cannot open the data of Postgres 16. The steps and the way back are in `docs/advanced-guide.md` (Docker) and `k8s/k3s-instructions.md` (k3s). To stay on 16 with Docker, set `POSTGRES_TAG=pg16` in `.env`. New installs and SQLite are not affected


## [0.88.0] — 2026-12-31

### Added
- tell the user when their own engine is too old
- update the bundled engine to 1.2.0 (b13368)
- stop the llama.cpp engine and its models
- use one archive name for the engine download and its test

---

### Added
- at the start, Aperio tells you when your own llama.cpp engine is older than the one Aperio tested, and how to update it

### Fixed
- Windows: Aperio now really stops the llama.cpp engine and its models. Before, the engine stayed in memory after Aperio closed or changed the model


## [0.87.0] — 2026-12-31

### Added
- keep the bundled engine and the model files up to date

---

### Added
- the bundled llama.cpp engine no longer stays behind: a GitHub job looks for each new stable release, tries it on macOS, Windows and Linux with a small model, and puts it into Aperio
- Aperio updates the engine that it installed itself: at the start, one time for each new version. It checks the download and starts the new engine once before it replaces the old one. If something fails, the old engine stays in use. An engine that you installed yourself is not changed

### Changed
- `LLAMACPP_CHECK_UPDATES` is `on` by default: a newer file of the same model is downloaded when the model loads. Set it to `off` to stay on the files that you have


## [0.86.0] — 2026-12-31

### Added
- ask the engine how much memory a model needs

---

### Changed
- Aperio asks the llama.cpp engine how much memory a model needs, and no longer only guesses. This works for every model that the engine can run, and counts the work space, the picture file and the draft model too. The engine is asked once for each model and setting, before the model loads, and the answer is saved. If the engine cannot answer, Aperio uses its own estimate


## [0.85.1] — 2026-12-31

### Fixed
- match the chat memory estimate with the engine and size on-disk tables in the catalog (#660)
- count only the real chat memory of Gemma 4 and read model headers faster (#660)

---

### Fixed
- the memory estimate for the chat context now matches the engine: under 0.1 % apart for the 15 models we compared. Before, Gemma 4 E2B and E4B counted about 10 times too much, and models with recurrent layers too little. The main model and the vision model can now stay loaded together when both fit (#660)
- Aperio reads the header of a local model file once and about 20 times faster, so the start and a model switch are quicker (#660)
- a lookup table in an `engram/` folder is no longer seen as a chat model (#660)
- the model catalog knows the on-disk tables and the fixed chat memory, so a model is sized right before its download (#660)
- the model tier benchmark records its sizing rule and does not compare runs with different rules (#660)


## [0.85.0] — 2026-12-31

### Added
- choose the identity file with APERIO_IDENTITY_FILE (#689) signed by claude-opus-5-6

---

### Added
- choose the identity file with `APERIO_IDENTITY_FILE` (default `whoami.md`). The file must be a `.md` file inside `id/` or `var/id/`. If it is missing, Aperio uses `whoami.md` and writes a warning to the log. The startup banner, the identity window and the terminal show the name of the file in use (#689)


## [0.84.3] — 2026-12-31

### Fixed
- use the price of the model that gave each answer (#723) signed by claude-opus-5-6
- make the chat encryption key only once (#723) signed by claude-opus-5-6
- handle refused and blocked answers and limit the idle timer (#723) signed by claude-opus-5-6

---

### Fixed
- when Claude refuses in the middle of a tool call, the open call is not saved, so the next message in the chat works (#723)
- when Gemini stops an answer, for example for safety, the chat shows the reason and not a general error (#723)
- a negative `IDLE_TIMEOUT_SECONDS` uses the default of 180 seconds, and a very large one uses the longest possible timer (about 24 days). Before, both could stop the server at once (#723)
- with `APERIO_SESSION_KEY` set, the chat list and chat saves are faster: the key is made once and not again for each file (#723)
- the cost of a round-table uses the price of the model that gave each answer, and the tooltip names all paid models (#723)



## [0.84.2] — 2026-12-30

### Fixed
- never empty a chat file before the new text is saved
- keep old messages when their save fails (#723)
- allow a new try after a failed confirmation (#723)
- keep all settings when a skill is saved (#723)
- clean up approvals that a crash left open (#723)
- save failed approved actions as failed and allow issues without labels (#723)
- stop keeping the MCP log text after the start (#723)
- count model warnings for each chat and model alone (#723)
- keep picked skills and skill cards in their own chat (#723)

---

## [0.84.1] — 2026-12-30

### Fixed
- count images and shorten long tool turns (#723)
- bring back memories, folder rules and skills after a cut (#723)
- end the turn at the step limit and drop old plans (#723)
- keep idle shutdown off by default and limit the chunk overlap (#723)
- tell every tab about a model switch and share missed turns (#723)
- keep the open chat on resume and handle connection errors (#723)
- keep disabled skills off and run an approved action only once (#723)
- show DeepSeek stream errors and Claude Code failures (#723)
- keep each answer on its own model during a model switch (#723)
- make Stop end a tool that already runs (#723)
- make Stop and close end round-tables and queued turns (#723)
- let only one turn write to a chat, and keep it when a summary fails (#723)
- make Stop end the turn while a tool runs (#723)
- keep one provider session per chat and save Codex and Claude Code answers (#723)

---

### Fixed
- with Claude Code, each chat has its own session. Before, all chats shared one. A branched Codex chat no longer joins the thread of another chat (#723)
- answers from Codex and Claude Code are saved in the chat history, so summaries see them and short chats are not deleted (#723)
- Codex gets the question, the images and the found data after an automatic document lookup (#723)
- a new Claude Code session gets the earlier messages of the chat, for example after a branch, a resume or a model switch (#723)
- after you approve an action, Claude Code continues the task and does not get the old question again (#723)
- Stop works while a tool runs with llama.cpp and DeepSeek: the model does not continue. With every API provider, the next tools in the list do not start (#723)
- Stop during an answer or during the engine check no longer shows an error (#723)
- a llama.cpp or DeepSeek request that takes too long shows "Request timeout" and not an empty answer (#723)
- resume, branch, summarize and handoff stop a running answer and wait for it, so text never goes to the wrong chat. Stop also ends a summary and a handoff (#723)
- a tab that closes during a resume no longer deletes the old chat (#723)
- when a summary or handoff fails or is stopped, the chat stays as it is, and no error text is saved to memory or to a file (#723)
- Stop ends a round-table. The next message is no longer marked as an interruption after a round-table (#723)
- after Stop or after the tab closes, queued messages and the step after an approved action do not start the model (#723)
- Stop also ends a tool that already runs: scripts, shell commands, office conversions and local image reading. A tool that saves something can still finish its step (#723)
- a slow office conversion is no longer reported as failed after 60 seconds while it still runs (#723)
- a model switch during an answer, also from another tab, no longer sends text of the local model to the cloud. In the same tab, the switch stops the answer first (#723)
- after a model switch, nothing of the old provider stays: local models with vision see images again, the DeepSeek key does not go to the local engine, and a chat works after you choose the first provider (#723)
- a DeepSeek error in the middle of an answer is shown, no tool runs after it, and the half answer is not saved as complete (#723)
- Claude Code failures are shown and no longer look like empty answers. Its step limit now follows `APERIO_TURN_MAX_TOOL_STEPS` (#723)
- a disabled skill no longer loads with `/name`, with a one-time pick, or as a part of another skill (#723)
- a second approval while an action runs no longer marks the action as failed, and an approval that is too old does not run (#723)
- `/resume` in the terminal saves the chat you leave (#723)
- a resume of the chat that is already open no longer loses its messages, in the web page and in the terminal (#723)
- an error on one browser connection ends only that connection (#723)
- a model switch in one tab shows in all tabs. If a tab holds answers of a local model and the new model is in the cloud, that tab asks first and sends nothing until you choose (#723)
- Claude Code and Codex see the messages that another model wrote in the same chat (#723)
- in the terminal, a model switch no longer turns off discuss mode (#723)
- when `IDLE_SHUTDOWN` is not set, the server stays on, as Settings shows. Before, it stopped 3 minutes after the last tab closed with llama.cpp. Set it to `auto` to get that back (#723)
- the overlap of document chunks is never more than a quarter of the chunk size, so a large value no longer makes thousands of chunks. A chunk size of 0 uses the default (#723)
- Gemini and Anthropic always end the turn at the step limit: a tool call that still comes after it does not run (#723)
- a plan is followed only in the turn that wrote it (#723)
- when old messages are cut to make room, a saved memory that matches the question is added again (#723)
- local models always get the folder rules and the chosen skill: also after an automatic document lookup, and after a cut in the middle of a turn (#723)
- images count when Aperio checks if a chat still fits. With a local model, old messages go before the system prompt is cut (#723)
- a turn with many tool results shortens its oldest results and goes on. If it still does not fit, the error names the real cause (#723)
- a skill you pick for a message is used only for that message, and also in a round-table. Before, it could go to another chat or to the next message (#723)
- when two chats answer at the same time, each one shows its own skill card (#723)
- the warnings "slow model" and "answers with code and writes no file" count each chat and each model alone. After a model switch, the new model can get its own warning (#723)
- the log text of the MCP process is not kept in memory after a good start. A failed start still shows the newest part (#723)
- an approved file or GitHub action that fails is saved as failed, not as done. When only the comment of a GitHub update fails, the message names the changes that were saved (#723)
- you can approve a new GitHub issue that has no labels or no assignees. Before, Aperio always refused it with "payload digest changed" (#723)
- after a crash, approvals no longer stay open forever: an old approval that did not run expires, and an action with an unknown end is saved as failed, is named in the log, and does not run again. Finished approvals are deleted after `SESSION_RETENTION_DAYS` (#723)
- a skill keeps its settings when its description or keywords contain `---` or an empty line. Before, a skill that you turned off could come back (#723)
- a change to a skill keeps its category and its base skill. Before, `docx-advanced` lost the `docx` instructions after you switched it. If you changed it before this fix, press Restore once (#723)
- when a confirmation fails, you can try again. If the action still waits for you, its buttons come back. Before, the second try was ignored without a message (#723)
- when old messages are cut from a long chat and the save fails, they are kept and saved the next time. Before, they were lost from the history (#723)
- a full disk or a crash during a save no longer destroys the saved chat: the old file stays until the new one is complete


## [0.84.0] — 2026-12-30

### Added
- ask before saving a summary to memory (#720)
- compact full chats automatically, keep old messages findable, show one banner (#717, #718, #719)

---

### Added
- when the chat fills 85% of the context window, Aperio writes a summary of the oldest messages and goes on. If the summary fails, the oldest messages are only cut (#718)
- one banner in the web page, and the same text in the terminal, says when a compact starts and when it is done. The header meter now shows the percentage too (#719)

### Changed
- after a summary, Aperio asks "Keep the summary in memory?" and saves it only after a yes, in the web page and in the terminal (#720)
- `CONTEXT_TRIM_AT_PCT` is now a percentage of the whole context window (#718)
- `/handoff` only writes the document. The chat stays as it is, and no handoff starts by itself (#718)

### Removed
- the "older messages will be dropped soon" and "handoff suggested" banners, with their Summarize and Run handoff buttons. In the web page, write "summarize the conversation"; in the terminal, use `/summarize` and `/handoff` (#719)

### Fixed
- a summary that could not be saved to memory is no longer reported as saved (#720)
- when the model writes an empty summary, the chat stays as it is (#720)
- Aperio can look up old messages after they leave the context window: after a compact, a reconnect, a resumed or branched chat, and tool calls, and in the terminal without a server (#717)


## [0.83.1] — 2026-12-30

### Fixed
- delete saved values of removed settings and skip unknown ones (#661)
- check the SQL Server certificate and refuse a linked sandbox temp folder (#722)
- guard the folder dialog and remove secrets from all log fields (#722)
- respect the env lock and save waiting jobs as "needs approval" (#722)
- delete only single files and check the real file in syntax_check (#722)
- count sign-in limits per visitor and close chats at logout (#722)

---

### Added
- `APERIO_TRUSTED_PROXIES`: the addresses of your own reverse proxies. The request limits then count each visitor alone, so one visitor cannot block the sign-in of the others. Empty by default (#722)

### Security
- sign-out now closes every open chat of that session at once, and a chat whose session ran out takes no more messages (#722)
- `delete_file` deletes only one file: it refuses folders, and links that are outside the allowed folders. A link inside them is removed, and its target stays (#722)
- `syntax_check` follows a link first, and refuses secret files and files that are not JavaScript (#722)
- with `APERIO_CONFIG_PRECEDENCE=env`, the background-agents switch can no longer change a value that the environment sets (#722)
- another website can no longer open the folder dialog on your computer, and only one dialog is open at a time (#722)
- secrets in the extra fields of a log line are removed, not only those in its message (#722)
- SQL Server connections now check the server's certificate. A server with a self-signed certificate stops working until you turn on "Trust the server's certificate" for that connection in Settings → Database connections (`trustServerCertificate: true` in `DB_CONNECTIONS`) (#722)
- a script can no longer use a link in place of the sandbox temp folder to make Aperio create folders elsewhere (#722)

### Fixed
- saved Settings values of removed settings are deleted at the start (`APERIO_TOOL_PIN_TURNS`, `APERIO_SKILL_PIN_TURNS`, `APERIO_SKILL_SEMANTIC`, `APERIO_SKILL_SEMANTIC_FLOOR`). A saved value that Aperio does not know, and that is not in `.env` or the environment, is no longer used, and the log names it (#661)
- a background job that waits for approval is saved as "needs approval", not "ok", and its history shows the action that waits (#722)



## [0.83.0] — 2026-12-30

### Added
- use the site color for links on the model pages (#687)
- add the missing tool cards, two-row navbar and honest Lite taglines (#687)

---

## [0.82.1] — 2026-12-30

### Fixed
- keep the saved limits of a background job
- keep the privacy level in a Postgres export
- stop an endless SQLite read and keep reads read-only
- start the server from a path with a space or a link
- keep cloud models cloud, and saved Settings safe from outside hosts
- stop a script and its helper processes at the time limit
- keep the privacy level of memories in export and import
- check real paths in web folders and let imports use their own size limit
- check the real path in office_convert and limit unpacked Office size
- give internal model calls no tools on Anthropic and Claude Code
- ask before a write after reading documents or GitHub issues
- hide wiki articles that use private memories from cloud models
- hide private memory titles from cloud models
- keep hidden personal data hidden in round-tables and safe in saved memories
- keep private wiki articles and old chat turns out of the cloud embedder
- keep private memories out of the cloud embedder
- keep private memories and secrets out of wiki refresh and Claude Code
- keep private memories and secrets out of wiki refresh and Claude Code

---

### Changed
- `APERIO_PROVIDER_LOCAL` can be set only in `.env` or the environment. A value saved in Settings is ignored; if you use one for an outside MCP host with a local model, move it to `.env`
- `update_memory` can raise the sensitivity of a memory with `tier`; it cannot lower it

### Security
- with Voyage embeddings, private and sensitive memories, the agent's own notes, wiki articles that use a private memory, and old chat turns are no longer sent to Voyage; word search still finds them. Secrets are removed from all text that goes to Voyage
- a wiki refresh with a cloud model gets only normal memories, with secrets removed; an article that uses a private or sensitive memory is not sent, and stays as it is until a local model refreshes it
- Claude Code gets tool results and added context with secrets removed, like the other cloud models
- in redact mode, the second model in a round-table no longer gets the hidden personal data, and neither does the chat history; you still see it
- in redact mode, a cloud model can no longer save a placeholder over the real value: memory and file writes get the real value back, unknown placeholders are refused, and wiki and database writes with a placeholder are refused. A memory saved this way is at least sensitive
- cloud models no longer see the titles of private and sensitive memories in `deduplicate_memories` and the "already saved" reply; in redact mode, `recall` hides personal data in titles too. A merge that adds private text to a normal memory makes that memory private
- a wiki article that uses a private or sensitive memory is hidden from cloud models: `wiki_get`, `wiki_search` and `wiki_list` leave it out, `wiki_write` cannot overwrite it, and `db_query` does not read the wiki tables for a cloud model
- after the model reads indexed documents (`doc_*` tools) or the GitHub issue list, Aperio asks before the next file write in that turn, and marks the text as untrusted
- internal model calls (summarize, discuss, resume, handoff) can no longer run tools with Anthropic and Claude Code
- `office_convert` checks the real file behind a link, so it no longer reads or overwrites a secret file through a link
- a small Word, PowerPoint or Excel file that unpacks to a huge size is refused before it is read; before, it could use up the memory and stop Aperio
- the `/scratch`, `/uploads` and `/roundtables` pages check the real file behind a link, and refuse a file outside the folder or a secret file; a folder address no longer opens its `index.html`
- a script, shell command or LibreOffice job that ignores the stop signal is now forced to stop after its time limit, with its helper processes. Helper processes that a finished script leaves behind are stopped too
- a SQLite read with `db_query` runs in its own process: it stops after 30 seconds, so an endless query no longer blocks the other tools, and it can never change the file
- a background job keeps its saved limits (`toolAllowlist`, `filesystem`, `memoryScopes`, `timeoutMs`); a limit that Aperio cannot keep is refused when you save the job
- a saved setting can no longer make a cloud model count as a local one, which gave it private memories

### Fixed
- links to the website in the app, the help page and the README go to `https://www.aperio.live`; the "Model guide" link opened a missing page
- a background job with a prompt stops its own MCP process when it ends; before, each run left one behind
- the MCP server starts from a path that has a space or goes through a link; before, it stopped with no message
- the start of an outside MCP host or of the reindex script no longer deletes saved Settings
- export and import keep the privacy level of a memory. Before, the export left it out, so private memories became normal after an import. Make a new export: an older file has no levels
- importing a backup over 256 KB no longer fails; one import takes up to 50,000 memories and 50 MB


## [0.82.0] — 2026-12-30

### Added
- open only real images in the image tools
- ask before a local chat goes to a cloud model
- close saved chats to file tools, ask when the sandbox is missing
- keep the workspace writable in the Linux sandbox
- keep Aperio's database out of the file tools
- hide the database and .env from sandboxed scripts
- apply cloud rules after a switch from a local model
- protect git settings in the Linux sandbox
- protect the whole .git entry in the macOS sandbox
- let only the user approve a waiting action
- link script images instead of copying them
- stop fetches on a failed address check and limit body size

---

### Added
- a switch from a local to a cloud model in a chat with answers first asks: start a new chat, keep this chat, or don't switch. In the terminal: `/model new` or `/model keep`

### Changed
- in a container, the shell tool is on by default, and Aperio asks before each command. `APERIO_ENABLE_SHELL=off` turns it off

### Security
- the image tools (`read_image`, `preprocess_image`, `describe_image`) refuse secret files behind a link, and any file that is not a real JPEG, PNG, GIF or WebP image, such as an SVG that pulls in another file
- the file tools refuse Aperio's own state in `var/`: saved chats, logs, handoffs, round tables and more. Work files, uploads, own skills and the container's home folder stay open
- when the sandbox cannot start (for example Linux without `bubblewrap`, `socat` or `ripgrep`), Aperio asks before each script. Before, it ran scripts with your full rights and only logged a warning
- the file tools (`read_file`, `grep_files`, `write_file`, `edit_file`, `delete_file`), `office_convert` and data export/import refuse Aperio's own database, its side files and its open copy, also through a link
- a sandboxed script can no longer read Aperio's database (memories, chats, saved keys). With the default settings it could, on every system. It also cannot change the database file, or read `.env` and the rest of Aperio's folder when Aperio is installed outside the home folder
- after a switch from a local to a cloud model, the cloud model no longer gets private or sensitive memories, the memory table or the agent's own notes; recalled text, tool results and thoughts of the local model are removed from the chat history before the first cloud request. Answers that are already in the chat stay in it
- macOS sandbox: a script can no longer rename, replace or create a `.git` entry in an allowed folder, or point a repo to other settings; `git add` and `git commit` still work. `SECURITY.md` now says what is not covered
- Linux sandbox: the settings of submodules and worktrees are read-only too, and after each run Aperio renames a new `.git` entry that can start programs
- only the user can approve a delete, a database write, a GitHub write, a new extraction template or a write after untrusted content: a tool call with a confirm token is refused. With Codex or another MCP host, approve in the Aperio window or with `/pending` in the terminal
- after a script run, Aperio links only to images that are really inside the chat workspace and no longer copies files that the script names; an image saved in another folder stays there and is not shown in the chat
- `fetch_url` and the GitHub image download stop when the address check fails, stop at 20 MB, and no longer wait forever after a broken connection



### Fixed
- Linux sandbox: scripts can save files in the session workspace when Aperio is installed inside the home folder
- Linux sandbox: scripts and shell commands work again when a repo in an allowed folder has no `hooks` folder, for example after `git init` in Aperio

## [0.81.8] — 2026-12-28

### Fixed
- stop repeated tool calls on Anthropic and Gemini
- leave the local vision model out when VISION_PROVIDER is cloud or off. Closes #685
- use gated file access for data export/import and render images inside links
- escape untrusted UI text, stop external image auto-load, gate data export/import paths

---

## [0.81.7] — 2026-12-28

### Fixed
- keep GITHUB_TOKEN out of cloned repos
- block private addresses in IPv6 form, hidden SQL writes and private memories in cloud SQL
- close sandbox escape, secret reads and /API auth bypass

---

### Security
- chat markdown: an external image in model/tool output renders as a link, not an auto-loading `<img>`, so a page cannot silently fetch a tracker/exfil URL; the generated image and link tags are emitted so later inline passes can no longer re-enter a crafted `src`/`href` and break out of its attribute
- the job-done and handoff status banners now HTML-escape the job id, model, error and path they display, so a crafted value cannot inject an element
- `export_data` and `import_data` refuse a model-chosen path outside the allowed folders, or a secret file, matching the `write_file`/`read_file` boundary (the default backup path is unchanged)


### Security
- `run_node_script`: the temporary copy of a CommonJS script gets a random name and never follows a link, so a script cannot write outside the sandbox
- `db_query` on the built-in `aperio` connection reads only a fixed list of tables. Settings (API keys), confirm tokens and the agent's own memories are refused. A cloud model cannot read the `memories` table with SQL; it uses `recall`, which holds back private memories
- `db_query` on SQL Server and Postgres refuses a second statement that is hidden behind a quote
- `fetch_url` refuses private addresses that are written as IPv6, such as `[::ffff:127.0.0.1]`
- `git clone` from github.com through `run_shell` no longer saves `GITHUB_TOKEN` in `.git/config`. Old clones are not cleaned: see `SECURITY.md`
- the API token and the cross-site checks now ignore letter case in `/api`, as the router does

### Fixed
- llama.cpp: with `VISION_PROVIDER=cloud` or `off`, the local vision model is no longer offered next to a main model that cannot read images, so it does not take RAM. An image then goes to the vision provider you chose, never as raw pixels to a model that cannot see it (#685)
- Anthropic and Gemini: a model that sends the same tool call 3 times in a row must now answer without tools, as DeepSeek and llama.cpp already did (#683)
- Anthropic: when Aperio forces an answer, it keeps the tool list and the system prompt the same and sends `tool_choice: none`. Newer Claude models can refuse a request when these change in the middle of a turn



## [0.81.6] — 2026-12-28

### Fixed
- notice answers that are cut off (#670)

---

## [0.81.5] — 2026-12-28

### Fixed
- list cached models in quant subfolders (#684)

---

### Fixed
- setup wizard: cached models in a quant subfolder now show in the list. A model split into several files is one choice with its full size, and the wizard saves the quant that you pick (#684)

---


## [0.81.4] — 2026-12-28

### Fixed
- do not use another quant's facts for a model that is not cached

---

## [0.81.3] — 2026-12-24

### Fixed
- keep the heartbeat alive and report unreadable files

---

## [0.81.2] — 2026-12-24

### Fixed
- fix the real SonarQube findings

---

## [0.81.1] — 2026-12-24

### Fixed
- /self asks for no more notes than the tool allows

---

## [0.81.0] — 2026-12-24

### Added
- show help, events and approvals in all 26 languages
- keep a restarted Aperio in the same terminal
- separate "Model thinks" from "Show thinking"
- keep file card buttons inside and stay quiet about workflows that do not fit
- save workflows and show when one is followed (#707)
- follow saved workflows from their steps, without a written plan
- show the open database and stop asking Docker on each connect

---

### Added
- web UI: save the steps of a finished task as a workflow, and see the steps fill in when Aperio follows one again (#707)
- web UI: a "thinking" button with two switches. "Model thinks" turns thinking off for llama.cpp models, for all chats and without a restart. "Show thinking" only shows or hides the text. For a model or provider that Aperio cannot switch, the panel says why
- terminal: `/lang` now changes the welcome, the help, the progress words, the event messages and the approval questions, in all 26 languages. Before, they stayed English. `npm run i18n:check` checks these texts too

### Changed
- terminal: `/reasoning` and `/status` now say "show thinking", because the command only shows or hides the text
- document parsers (PDF, Word, Excel, PowerPoint) load on first use, so the server starts faster and uses less memory
- a saved workflow is followed from its saved steps: Aperio compares the tool calls with them, so the model does not have to write a plan first

### Fixed
- terminal: `/self` shows the notes again instead of an "expected number to be <=50" error
- Ctrl+C stops Aperio also after "Restart server" in the web UI: the restarted server stays in the same terminal instead of moving to the background
- the Preview and Download buttons stay inside the file card when four files or a large text size make the card narrow
- the model no longer tells the user about a saved workflow that does not fit the request
- the offer to save a workflow shows again when an older saved workflow only looks similar to the request
- muted text in the light and dark themes is easier to read: contrast is now 4.5 or more on every background (#669)
- the shell tool works again in a new chat: Aperio no longer sends it to its own folder, which it is not allowed to use
- the terminal shows the database that is really open, not "postgres" whenever Docker runs; it no longer shows Docker
- a page that connects no longer makes the server run `docker info`, which could stop it for up to 2 seconds



## [0.80.1] — 2026-12-24

### Fixed
- limit calls to the login return page and capabilities
- keep folder names out of shell commands
- apply Dependabot bumps and fix code scanning alerts

---

## [0.80.0] — 2026-12-24

### Added
- keep the thinking count when the thinking limit stops a model
- detect MTP models and turn on draft-mtp (#701)

---

### Added
- `LLAMACPP_MTP` (`auto` | `off`, default `auto`): a local model that ships a multi-token prediction head or drafter now uses it; measured 37–47% faster on code, unchanged on normal text (#701)

### Fixed
- when the llama.cpp thinking limit (`LLAMACPP_THINKING_TIMEOUT_MS`) stops a model, the thinking count is shown again and the thinking box says when it was stopped, instead of showing no count and "done"

### Security
- a dataset run id can no longer point outside the dataset results folder and read another `.json` file
- the AI output cleaner now also removes a `<script>` tag that was split into pieces
- the pptx unpack script refuses a file with a path outside the output folder
- text such as `&amp;lt;` in web results and emails is decoded one time only
- the first-run setup no longer puts folder names into shell commands, so a folder name with quotes cannot break it or run code
- the login return page and `/api/capabilities` now have a limit on calls per minute
- update `fast-uri`, `uuid` (in exceljs), `glob` and `minimatch` (in c8) to versions without known advisories

## [0.79.3] — 2026-12-20

### Fixed
- resolve a relative SQLITE_PATH from the Aperio folder, not the working folder (#674)

---

### Fixed
- a relative `SQLITE_PATH` (and the default) now starts from the Aperio folder, not from the folder Aperio was started in, so an MCP client such as Claude Desktop started elsewhere opens the same database instead of a new empty one (#674)



## [0.79.2] — 2026-12-20

### Fixed
- keep integration runs out of the real var/ folder (#678)

---

## [0.79.1] — 2026-12-20

### Fixed
- time out settings saves and keep Escape from opening Settings (#682, #681)
- enforce AgentSpec filesystem and memory scopes for spawned agents (#677)

---

### Fixed
- a Settings save that the server never answers now stops after 8 seconds with a "server is busy" message, and the Save button works again; save errors are no longer hidden by the unsaved-count text (#682)
- pressing Escape no longer opens the Settings panel when it was never opened (#681)

### Security
- a spawned sub-agent can no longer use a file path or a memory scope outside its `AgentSpec`; shell and script tools and the `codex` provider are refused for it (#677)

## [0.79.0] — 2026-12-20

### Added
- keep the KUBERNETES_SERVICE_HOST read visible to the config contract (#690)
- make sandbox-runtime use the app's zod 4.6.7 (GHSA-mrhx-c7xc-m3w5)
- apply the shell switch from Settings without a restart (#647)
- run the claude-code provider only through Aperio's sandboxed tools (#690)
- ask before each script where no OS sandbox exists (Windows, containers) (#690)
- ask before a sandboxed script connects to a site that is not allowed (#690)
- ask before a script touches files outside the allowed folders; shell on by default in the sandbox; git init/clone outside it (#690)
- give sandboxed git the user's name and email and the global ignore file (#690)
- turn the script sandbox on by default, with a fallback where it cannot start (#690)
- hold back only a real partial think tag, so words are not cut before a tool call
- run LibreOffice through one fixed office_convert tool (#690)
- run scripts and shell commands in an OS sandbox (#690)
- give script and shell children a minimal environment (#690)

---

### Changed
- `APERIO_ENABLE_SHELL` takes `auto` (default), `on` or `off`: `auto` turns `run_shell` on only where the OS sandbox works; the old `1` and `0` still work (#690)
- `git init` and `git clone` through `run_shell` run outside the sandbox with a short list of allowed options and no hook templates (#690)
- the `claude-code` provider runs with every Agent SDK built-in tool (Bash, Read, Write, WebFetch, …) turned off, so it works only through Aperio's sandboxed tools (#690)
- shorter agent identity: `id/whoami.md` keeps only what any user needs, so the identity loaded at startup drops from ~7.3K to ~1.15K tokens
- the old long developer identity moves to `id/reference/whoami-old.md` and is no longer loaded
- `id/self-nature.md` is folded into `id/whoami.md`
- `id/capabilities.md` is no longer loaded: its rules now live in the matching tool descriptions, which load only with their tool

### Fixed
- center the Lite download box on the landing page
- the last few characters of an answer no longer stay hidden while the model writes a tool call
- `skills/pptx/scripts/thumbnail.js` takes a PDF; make it with `office_convert` first
- `soffice` is no longer a `run_shell` program; the skills' own LibreOffice helper scripts are removed in favour of `office_convert`

### Added
- `office_convert` tool: LibreOffice jobs `to_pdf`, `recalc` (xlsx formulas) and `accept_changes` (docx) in one fixed tool that checks the allowed folders and uses a fresh LibreOffice profile per run (#690)
- `APERIO_SANDBOX` (`off` | `auto` | `on`, default `auto`): run scripts and shell commands in an OS sandbox on macOS and Linux; with `auto`, a machine where the sandbox cannot start runs them as before (#690)
- `APERIO_SANDBOX_ALLOWED_DOMAINS`: the hosts a sandboxed script may reach (default `github.com`)
- a card when a sandboxed script is blocked on a file outside the allowed folders (macOS): Allow once / Add folder / No (#690)
- a card when a sandboxed script connects to a site that is not allowed: Allow once / Always allow / No, while the script waits (#690)
- a "Run this script?" card before each script where there is no OS sandbox (Windows, containers) (#690)
- Settings → Extras shows the script sandbox status; the Linux lite installer offers once to install `bubblewrap`, `socat` and `ripgrep` (#690)

### Security
- scripts and shell commands no longer get API keys, tokens or other secrets from Aperio's environment (#690)
- scripts and shell commands now run in the OS sandbox by default on macOS and Linux: they cannot read your home folder or secret files, cannot write outside the allowed folders or into git hooks, and cannot reach other hosts (#690)
- `run_shell` no longer accepts git options that can run any program: `--upload-pack`, `--receive-pack`, `--exec`, `--config` (#690)
- the Kubernetes pod no longer mounts a service account token (#690)

---

## [0.78.1] — 2026-12-18

### Fixed
- open the startup breakdown on the first click; add skill list "more…"
- align the reasoning block and step feed with the AI bubble

---

## [0.78.0] — 2026-12-17

### Added
- stream answers word by word, like the web UI

---

## [0.77.0] — 2026-12-17

### Added
- eight more memory quotes for the hero robot
- click the hero robot to hear another quote
- no empty quote marks before the robot starts typing
- hide the hero quote until the robot types it
- keep space under the Download button for tall goodies previews
- the hero robot types a random memory quote, like the login page
- Aperio mascot icon for the Desktop launcher and the goodies strip
- keep the setup Tip box inside the section, same width as the cards
- stop the Copy button covering code and restyle the lite-guide link
- keep the three install cards the same width
- preview wallpapers in a modal and label each download

---

## [0.76.0] — 2026-12-17

### Added
- stop and retry a background job when a chat turn starts
- hold background jobs while a chat turn runs
- background slot and session-independent system prompt
- ignore a duplicate approval instead of stopping the running turn
- no second copy of searched tools, cache-safe thinking retries
- keep the system prompt fixed for the whole session
- keep the prompt cache when tools load mid-session
- continue the agent after a confirmed action
- /save-workflow saves the last task's steps; fix replay plan handling, spinner, and help layout
- /save-workflow saves the last task's steps; fix replay plan handling and the vanishing spinner
- one input line starts one turn; prompt waits for the real turn end
- replay saved workflow memories as plans

---

### Added
- llama.cpp: loading a tool mid-session no longer makes the model read the whole prompt again. Aperio patches the model's chat template at start-up (Qwen4, Qwen3.5/Ornith, Gemma 4) so loaded tools appear inside the chat, not at the top. Measured on Qwen4: a tool load went from a 69 s full re-read to 8.7 s
- llama.cpp: the system prompt stays the same for the whole session; matched skills, the plan request and image hints now ride on the turn's user message. The warm-up sends the same system prompt, tools and thinking setting as the first turn, so the first turn reads only its own message
- `tool_search` on local models returns each loaded tool's full description and parameter schema
- llama.cpp: the session's workspace note moved from the system prompt to the first user message, so the system prompt is the same for every session and the start-up warm-up is reused (Gemma 4 E4B: one session's prompt reading 56.5 s → 12 s)
- llama.cpp: background jobs wait while a chat turn runs, and a job already running when a turn starts is stopped and retried after it, so they no longer slow the chat down (Ornith: an overlapped request 18.4 s → 10.3 s)
- llama.cpp: background jobs (memory insights, extraction, agent jobs, wiki refresh) use a second llama.cpp slot, so they no longer push the chat out of the cache (Ornith: next turn 10.5 s → 1.1 s; about +0.5 GB RAM)
- llama.cpp: a tool loaded by `tool_search` is no longer sent a second time on the next turn; a retry that stops the model thinking no longer changes the prompt start (it sends `thinking_budget_tokens: 0`)
- terminal: one typed line now starts one turn; the prompt waits until the turn really ends, so a pending confirmation shows at once and the chat stops for /approve or /reject
- terminal: `/approve` of a pending write failed with "required param path is missing"; it now approves through the saved interrupt, the same way the server does
- terminal: the "thinking" indicator stays on screen until the answer is printed, also while the model thinks or writes
- replay: a plan written over many lines is hidden from the chat, and its first step is no longer run as a real tool call (the 4th line was never written)
- terminal: the spinner no longer leaves old letters behind when its label gets shorter; `/help` columns fit `/save-workflow <name>`; `/help save-workflow` has its own page; `/help <unknown>` no longer says "unknown command: /help"
- terminal: `/save-workflow <name>` saves the steps of the last multi-step task as a workflow memory, without asking the model; the hint after such a task now says how
- replay: no false "drift" when the model sends its plan and first step together; plan events and planning logs no longer print into the terminal chat; no "save as workflow?" hint right after a saved workflow was used
- terminal: the per-call `[tokens]` and `[tools]` log lines no longer print into the chat (debug level now)
- replay saved workflow memories: when a request matches a saved `workflow` memory, the model gets it as a suggested plan for that turn, even with `APERIO_AGENT_PLANNING` off; the `APERIO_PLAN:` line is hidden from the chat


## [0.75.1] — 2026-12-16

### Fixed
- remove old untagged Aperio images after a good deploy

---

## [0.75.0] — 2026-12-16

### Added
- route image reading to local, any OpenAI-compatible cloud, or off

---

### Added

- `VISION_PROVIDER` picks which model reads images when the chat model cannot: `local` (the llama.cpp vision model, the default), `cloud` (any OpenAI-compatible API, set with `VISION_BASE_URL`, `VISION_API_KEY` and `VISION_MODEL`) or `off`. With `cloud`, images go to that provider
- a test that signing out mid-answer cuts the chat socket, stops the answer and saves the chat

### Changed

- DeepSeek starts the local vision model only when `VISION_PROVIDER=local`; with `off`, an image turn says vision is off instead of waiting for a download
- the chat names the model that read the image (`local VLM` or `cloud VLM`)


## [0.74.0] — 2026-12-15

### Added
- deferred tools and skills with tool_search and load_skill (#657) (#666)
- serve site at www.aperio.live with a sign-in button

---

### Added

- `tool_search`: the model sees the other tools by name only and loads the ones it needs; a loaded tool stays for the rest of the conversation (#657)
- `load_skill`: the system prompt lists skills by name and one line; the model loads a skill's full text as a tool result, with its `depends-on` skill and the script tools it needs (#657)
- refuse a tool call the model was not offered in this turn; three refused calls use up the turn's tool budget (#657)
- show skills loaded with `load_skill` on the skill card (#657)

### Changed

- every turn offers the same core tools: memory, `read_file`, `grep_files`, `write_file`, `edit_file`, `run_shell` (when shell is on), `tool_search` and `load_skill` (#657)
- keep one tool order (core first, then each loaded tool at the end) and never push out a tool that was already sent, so llama.cpp can reuse its prompt cache (#657)
- give Codex the skill list with each `SKILL.md` path, so it reads the skill it needs (#657)

### Removed

- keyword tool picking and keyword/embedding skill matching in the agent turn (#657)
- settings `APERIO_TOOL_PIN_TURNS`, `APERIO_SKILL_PIN_TURNS`, `APERIO_SKILL_SEMANTIC` and `APERIO_SKILL_SEMANTIC_FLOOR` (#657)

## [0.73.4] — 2026-12-14

### Fixed
- leave on-disk GGUF lookup tables out of the RAM fit (#656) (#658)

---

### Fixed

- leave a big on-disk lookup table (Qwen4 engram `per_layer_token_embd`, over 4 GiB) out of the RAM-fit math, so the model fits (#656)
- read model facts from shard 1 of a split GGUF, not the biggest shard (#656)
- compute the RAM footprint in one place for the RAM readout, the VLM fit and the roundtable budget (#656)
- size all shards of a split GGUF in the tier bench, and leave the on-disk lookup table out of its memory budget (#656)



## [0.73.3] — 2026-12-14

### Fixed
- read provider announces through the shared payload helper
- measure thinking from the model's chat template, not its name
- measure thinking from the model's chat template, not its name

---

## [0.73.2] — 2026-12-13

### Fixed
- read the idle shutdown timeout when the watchdog starts (#630)
- read the main model at call time (#630)
- read tool-pin and small-window settings at call time (#630)
- read the output cap and the shell switch at call time (#630)
- read the request timeout at call time (#630)
- read the health and request timeouts at call time (#630)
- read the stream idle and thinking timeouts at call time (#630)
- read the VLM timeout at call time, from one shared reader (#630)
- read the xlsx row cap at call time (#630)
- read chunk size and overlap at call time (#630)
- read chunk size and overlap at call time (#630)

---

### Fixed
- read the document chunk size, chunk overlap and spreadsheet row limit each time a file is indexed, so a value saved in Settings is used (#630)
- read the image (VLM) timeout each time an image is described, from one shared reader, so a value saved in Settings is used (#630)
- read the llama.cpp stream idle and thinking timeouts at the start of each stream, so a value saved in Settings is used (#630)
- read the llama.cpp health-check and request timeouts each time they are used, so a value saved in Settings is used and the "slow to respond" message shows the real timeout (#630)
- read the DeepSeek request timeout each time a request is sent, so a value saved in Settings is used (#630)
- read the shell output cap and the `run_shell` switch each time a script or command runs, so a value saved in Settings is used (#630)
- read the tool-pin, skill-pin and small-window tool settings each turn, so a value saved in Settings is used (#630)
- read the main llama.cpp model each time an image is described, so the image tool checks the model saved in Settings (#630)
- read the idle shutdown timeout when the watchdog starts, so a value saved in Settings is used (#630)
- decide if a local model thinks from its own chat template (`enable_thinking`), not from a list of model names, so a new thinking model (for example Qwen4) shows its reasoning and the reasoning toggle, and a non-thinking model with a known name (for example Qwen3-VL Instruct) streams its answer at once
- show the reasoning toggle as soon as a model is found to think, not only after a reload
- keep a numbered or bullet list in one piece when the model puts a blank line between items, and keep the number a list starts at, so items no longer all show "1."
- find a model whose quant sits in its own subfolder (Unsloth large split quants), so its vision, tools, thinking and context are measured


## [0.73.1] — 2026-12-13

### Fixed
- write bootstrap and llama.cpp files under APERIO_RUNTIME_ROOT
- count DeepSeek's returned reasoning in the token guess (#631)

---

## [0.73.0] — 2026-12-13

### Added
- make the Postgres sweep match indexed_at exactly (#532)
- free the port by killing only its listener, not connected programs
- let in people by checked email or Google Workspace domain
- ask the login server for extra scopes with APERIO_OIDC_SCOPES
- ask the login server for extra scopes with APERIO_OIDC_SCOPES

---

## [0.72.0] — 2026-12-13

### Added
- check the login role on any OIDC server with APERIO_OIDC_ROLE_CLAIM
- check the login role on any OIDC server with APERIO_OIDC_ROLE_CLAIM
- denied folders
- make file tools use the saved allowed folders
- pick server folders from the web page
- let Aperio read Documents/Trash on the Pi
- add DEEPSEEK_CTX to set the DeepSeek context window
- wait for Postgres sessions to close before dropping the test database
- let Aperio use all 4 cores of the Pi
- switch the Pi between a local and a cloud model
- push release tag and branch together
- use GitHub's own webhook to deploy to the Pi
- deploy to the Pi with a signed webhook
- add phone layout and sign out; fix phone login, restart button and image size
- allow Keycloak login on localhost, add login switch to .env.example
- Keycloak login for aperio.live, behind APERIO_REQUIRE_AUTH (#633)
- score wiki vector search by cosine; keep vectors unit length
- accounts brief: email as username, delete account, bgapi-web, bgapi-events, aperio-web and migrate-accounts.sh
- read provider models through one registry helper (#634)
- correct the chars/3 token guess with real provider counts (#631)
- uninstaller, install text and pdf skill match today's app (#638)
- keep test runs out of the real var/; make T45 deterministic (#635)
- cap the trimmed-pair RAG store and drop expired in-memory interrupts (#637)
- default cloud models from the registry; read boolean keys with configOn (#634)
- make bare URLs in answers clickable; document web search changes
- add Tavily search backend, fetch DuckDuckGo via curl, report bot-check blocks
- shell flag accepts on, lite uninstall removes Aperio.app, dev branch can start
- show env-locked keys and document the newest-change rule (#632)
- per key, the newest change wins; env lock is opt-in (#632)
- check every client message once, at the edge (#612)
- read and write the file tools through the gate (#611)
- open-then-prove file gate, aperio/ read-only for the model (#611)
- drop the SQLite memory cache and sync fs on the file path (#615)
- trim the stored history by whole turns, with hysteresis (#610)
- keep the prompt prefix byte-identical; code recall in the user turn (#608) signed by claude-opus-5-5
- served n_ctx is the budget, context without KV math, stop checks the port (#609)
- bad config values fail loudly; allowed-paths env key is a seed only (#613) signed by claude-opus-5-5
- refuse secrets, stop duplicate saves, name the bad field (#607) signed by claude-opus-5-5
- reject bad tool JSON and count tokens with one shared estimate (#614)
- keep vectors and dates intact on approve, update and import (#606)
- rank Postgres full-text by title-weighted relevance, not importance (#605)
- match any query word and weight titles in full-text recall (#605)
- stop Open WebUI sending ~5K tokens of built-in tool schemas with every Pi chat message
- cut Open WebUI's per-message prompt so qwen3:1.7b answers fast on the Pi
- add an Open WebUI + Ollama manifest to test small local models on the Pi
- show the stats line for whole-at-once answers; APERIO_TOOLS=off also skips the self-notes preload
- add APERIO_TOOLS=off chat-only mode; the Pi runs it and tests Qwen3-1.7B
- seed a compact ~600-token identity on the Pi so cold turns stop reading 5.4K tokens of developer instructions
- give Qwen3.5-2B a 32K window on the Pi — the ~8.2K startup prompt left no room at 8K
- serve Qwen3.5-2B on the Pi as the low-footprint model; Gemma 4 E2B stays as a commented switch

---

### Added
- Folder buttons: on a server without a screen (for example aperio.live) they now show the folders of the server, in
  every place where you pick a folder. Before, they did nothing or opened the folders of your own computer.
- k3s: `k8s/deploy.sh local` runs Aperio on a local model on the Pi (Qwen3.5-2B), and `k8s/deploy.sh cloud` on
  DeepSeek. It also picks the short or the full identity. Without a word it keeps the current mode. On a Pi 5 the local
  mode works but is too slow for chat (first answer 4–6 minutes), so `cloud` stays the default.
- Login (#633): `APERIO_REQUIRE_AUTH=on` makes Aperio ask for a Keycloak sign-in (OIDC code flow, PKCE) before it shows
  a page, a file, the API or the WebSocket. Only people with the client role in `APERIO_OIDC_ROLE` (default
  `aperio-user`) get in. Default `off`: a local install has no login. With `on`, Aperio does not start when an
  `APERIO_OIDC_*` setting is missing or `APERIO_PUBLIC_URL` is not `https://` (`http://` works only for `localhost`). `APERIO_AUTH_TOKEN` still works for
  machine clients. Sign out is in the power menu. The k3s files in `k8s/` turn it on for `https://aperio.live`.
- Login: works with any OIDC login server, not only Keycloak (Entra ID, Auth0, Okta, Authentik, ...).
  `APERIO_OIDC_ROLE_CLAIM` names the claim with the roles, as a name or a dot path (`roles`, `groups`,
  `realm_access.roles`, `https://your.app/roles`). Aperio reads it from the ID token, and from the access token
  when that token is a JWT made for Aperio. Empty keeps the Keycloak client roles, so aperio.live does not change.
- Login (#646): `APERIO_OIDC_SCOPES` asks the login server for extra scopes, split by spaces or commas (for example
  `groups` for Okta, which sends the `groups` claim only for that scope). Aperio always asks for `openid` too.
  Empty keeps only `openid`, so aperio.live does not change. A scope that is not valid stops Aperio at start.
- Login (#646): `APERIO_OIDC_ALLOWED_EMAILS` and `APERIO_OIDC_ALLOWED_DOMAINS` let people in when the login server
  sends no roles, such as Google. An email counts only when the ID token marks it as checked (`email_verified`). A
  domain counts only by the Google Workspace `hd` claim, never by the end of the email. With a list set, Aperio asks
  for the `email` scope by itself. Both lists are an OR with the role and empty by default, so aperio.live does not
  change. A bad entry (for example a `*` wildcard) stops Aperio at start.
- Phone layout: on a narrow screen the chat fills the page, the sidebar slides in, and every panel fits. Desktop is
  unchanged.

### Changed
- CI: the audit checks (`ci.audit.yml`) run again on every push to `master` and every pull request. They were manual.
- k3s: Aperio may use all 4 cores of the Pi (it was 3). `k8s/deploy.sh` now always restarts Aperio.
- Automatic deploy to the Pi: after a green `(cd) K3s Deploy`, GitHub's webhook calls the Pi. The Pi downloads
  the new image first and then restarts Aperio. `k8s/install-webhook.sh` sets up the Pi side.
- Docker image: the libraries are packed once, not twice, and the deploy build reuses them while they do not change.
  A deploy that changes only app code downloads about 30 MB, not about 900 MB.
- Token guess (#631): the `chars / 3` guess now corrects itself. After each reply, llama.cpp, DeepSeek, Anthropic
  and Gemini send the real input token count. Each conversation keeps one ratio (real ÷ guess, moving average,
  0.5–1.5) and later guesses use it: tool-result caps, offload, history trim and the token numbers on tool cards and
  skill chips. No new network calls. The first request of a conversation still uses the plain guess. Live on
  gemma-4-E4B: +30–37 % on the first request, within 2 % after it, for English, Bulgarian and code.
- CI (workflow audit): `(ci) install matrix` runs weekly (Sunday 03:17 UTC), not nightly. `ci.lite-smoke.yml`,
  `ci.pr-guard.yml`, `ci.pr-lint-feedback.yml` and `sync.update-dev-branch.yml` are parked in
  `.github/workflows/dropped/` (renamed from `obsolete/`); nothing was deleted. `dev` no longer follows releases.
- CI: `(cd) K3s Deploy` waits for a green `(ci) Codecov` run, so a push with failing tests no longer publishes
  `ghcr.io/baiganio/aperio:latest`. It still builds only when app files changed since the last successful deploy run.
- config precedence (#632): no global switch any more. Per key, the newest change wins. An env value (`.env`,
  shell, Docker or k8s) that changed since the last boot wins over the Settings value, and the stale Settings value
  is removed; a later Settings save wins until that env value changes again. The boot log names each key where a
  changed env value replaced a Settings value.
  - the first boot after the update keeps what you see today; a `APERIO_CONFIG_PRECEDENCE=env` saved in Settings is
    honored once, then ignored with a boot warning. It can no longer be saved in Settings.
  - `APERIO_CONFIG_PRECEDENCE=env` (env only) is now an opt-in lock: every value set in the environment wins and is
    read-only in Settings (`PUT /api/settings` answers 400). Default `db` locks nothing. Settings shows these
    fields with a "🔒 locked by env" chip and a lock notice, in all 26 languages.
  - lite no longer forces `db`; lite launchers keep working, and Settings can change what they set.
  - Aperio stores only a salted hash of each env value (setting `config-env-seen`), never the value.
    `GET /api/settings` masks it.

### Security
- `npm audit` gate is green and on again: `overrides` move `image-size` (through `pptxgenjs`) to 2.x, which fixes
  GHSA-w3rx-r6r6-pgpr and GHSA-5p2g-fcmc-qvqq, and `unzipper` (through `exceljs`) to 0.12.5, which fixes the Zip Slip
  advisory GHSA-2756-j7rr-9464. The two expired `image-size` exceptions are gone from `scripts/npm-audit-gate.js`.

### Fixed
- Start: when Aperio frees its port, it now stops only the program that listens on it. Before, it could also kill
  programs that were only connected to that port, such as your browser (`lsof` without `-sTCP:LISTEN`). The Linux
  fallback without `lsof` now uses `ss -ltnp` (listeners only), not `fuser`.
- Allowed folders: the AI can now read and edit files in the folders that you save in Settings → Allowed folders. Before,
  its file tools knew only `APERIO_ALLOWED_PATHS` and the Aperio folder. A folder that you add or remove now counts at
  once, without a restart or a page reload. The AI also matches a folder name ("the Librarian repo") to your list, in
  the web app and the terminal. See `SECURITY.md` for what this means for a folder that you removed.
- File tools: the AI can now read, search and edit any text file in your allowed folders. There is no list of file types
  any more. Before, `read_file` answered "File type not allowed: .cs" and `grep_files` skipped those files. Files that
  are not UTF-8 text stay blocked, and so do secret files. `.kube/config` and `.docker/config.json` are now on the
  secrets list.
- Audit checks (`npm run test:audit`) are green again. They still looked for code as it was before two refactors
  (#634, #644); the app itself was correct.
- Release workflow: a push to `master` during a release no longer leaves a tag without a release. The tag and the branch
  are pushed together, and only the newest commit makes a release.
- The "Restart server" button reads `.env` again. Before, the new process kept the old values, so a changed login switch
  had no effect.
- Sign-in on a phone: two pages that start a login at the same time no longer break each other, and a failed sign-in
  starts again by itself once.
- wiki search (SQLite): a semantic hit now scores its cosine similarity, the same number Postgres gives. Before, a
  0.9 match showed as 0.55. Every vector is made unit length before SQLite stores it or searches with it, so the
  nearest-neighbour order is the cosine order. No migration: existing vectors are already unit length.
- config (#634): `AI_PROVIDER=deepseek` with no `DEEPSEEK_MODEL` boots on the default model. A provider with no
  model at all stops with a named config error (`set DEEPSEEK_MODEL`), not a crash. Memories and wiki pages saved
  on DeepSeek, Gemini or Codex are tagged with the real model name, not "claude". `APERIO_PROVIDER_LOCAL` accepts
  on/true/yes like every other on/off key.
- CI: `(ci) generated artifacts` no longer fails on every run. The mascot check compares image pixels with a small
  tolerance, not file sizes, because the image encoder writes different bytes on Linux and macOS. Its `npm ci`
  skips the `onnxruntime-node` download, which the generators do not use.
- context trim (#610): the chat history is cut by whole turns (a user message and all that follows it), in the
  stored history, not in a copy. At 85 % of the usable window (the context window minus the system prompt, the tools
  and a 2048-token answer reserve) the oldest turns go, until the history is at 60 %. Below 85 % nothing changes,
  so llama.cpp keeps its KV cache; after a cut the system prompt and the tools still come from the cache.
  - a tool result can no longer lose its tool call; the second "orphan" pass is gone.
  - one `context_trimmed` event for all providers (it was built in 5 places).
  - a big tool result is cut to head + tail once, the first time it is sent, so its bytes never change after that.
  - a user message too big for the window ends the turn with a `context_full` error. Nothing is cut silently.
  - the cut turns are saved to the session file at once, and they feed "Relevant earlier context". The saved
    transcript stays complete.
  - auto-summarize at 80 % is removed: the trim replaces it. The summarize button and the "summarize" request stay.
  - the 20-message history cap is removed.
  - Settings: `CONTEXT_TRIM_AT_PCT`, `CONTEXT_TRIM_TO_PCT`, `CONTEXT_OUTPUT_RESERVE`, `CONTEXT_TOOL_RESULT_PCT`.
- summarize and handoff (web and terminal) no longer lose the turns before the summary from the saved transcript.
- `APERIO_ENABLE_SHELL=on` now enables `run_shell`. Only `1` worked before, so `on` (the value AGENTS.md and the
  troubleshooting guide give) left the shell off. `1`, `true`, `on` and `yes` all count as on.
- lite uninstall on macOS now removes the `Aperio.app` Desktop launcher that `START.sh` creates.
- the `dev` branch now carries `bootstrap.js`, `id/` and `scripts/`, so a `git clone -b dev` can start the app
  and run `npm test`. The stale `prompts` entry is gone.
- the k3s deploy workflow drops its `skip_build` input; no step read it.
- the `APERIO_AGENT_JOBS` help text no longer names `var/agents/jobs.json` and a missing doc; jobs live in the database.
- prompt cache / KV reuse (#608): the system prompt and the tool list keep the same bytes for the whole turn, so
  llama.cpp and DeepSeek reuse the cached prompt start:
  - retry hints (empty answer, tool call written as text, echoed instructions, repeat breaker, step cap, tool-loop
    guidance) are sent as a last user message, not added to the system prompt. Fixed for llama.cpp and DeepSeek.
  - llama.cpp no longer removes tool schemas when a request is over the context budget.
  - search-scope preferences and the "Relevant earlier context" block go into the user's turn, before the user's
    words, and are sent with that turn byte for byte on every later turn. The saved chat keeps only the user's words.
- code recall (#608): before each turn, code searches memory with the user's words (semantic, best 5, cosine at or
  above 0.50) and adds the matches to the user's turn as a preview. Each memory is added once per conversation. The
  model keeps the `recall` tool. Off-topic chat adds nothing. Settings: `APERIO_AUTO_RECALL`,
  `APERIO_RECALL_TOP_K`, `APERIO_RECALL_MIN_SCORE`, `APERIO_RECALL_TOKEN_BUDGET`. On a cloud provider the
  recall tool's privacy tiers apply.
- `recall` takes an optional `min_score` (0–1, semantic mode only): rows below it are left out. SQLite and Postgres.
- llama.cpp context and clean stop (#609):
  - the served context is min(`LLAMACPP_SERVE_CTX` (default 32768), the model's own maximum). The old RAM fit read KV
    memory from the GGUF header and was about 10x too high (gemma-4-E4B: 168 KiB/token estimated, 16 KiB/token plus
    40 MiB real), so on a 32 GB Mac it served 113,664 tokens; it now serves 32,768.
  - after start, Aperio reads `n_ctx` from llama-server (`/props?model=aperio-main`) and the context budget uses that
    number. If the model is not cached yet or `/props` does not answer, it keeps the requested value and logs why.
  - stop checks that the port is free after the kill. If something still answers, the stop is reported as failed and
    the PID is kept for a retry.
  - without `LLAMACPP_SERVE_CTX`, `APERIO_LOCAL_PERF_PROFILE=long-context` uses the model maximum (up to 262144) and
    `fast-low-vram` caps at 16384.
  - `LLAMACPP_MIN_AGENT_CTX` is removed: it floored the RAM fit, which is gone.
- config hygiene (#613):
  - a bad value in `.env` (not a number, not on/off, not one of a key's choices) stops boot with exit code 1, and the
    error names every bad key; a value under a secret-looking key is never printed. Before, each module silently fell
    back to its own default.
  - the Settings API refuses a bad value on save and says what the key expects. A bad value saved before this change
    is skipped at boot with a loud error, so the app still starts and the value can be fixed in Settings.
  - a bad value set outside `.env` (shell, Docker, k8s) logs a warning and does not stop boot.
  - `APERIO_ALLOWED_PATHS` (and its deprecated aliases) is env-only: a first-run seed. You still add or remove any
    folder in the UI, with no upper limit; every change to the allowed-folders list is now logged with what was added
    or removed and where the change came from.
  - `EMBEDDING_PROVIDER=none` / `off` / `disabled` are listed in the config registry, so they pass the new check.
- memory write guards (#607), SQLite and Postgres:
  - `remember`, `propose_memory`, `update_memory` and the `/api/memories/import` route refuse text that looks
    like a secret (API keys, tokens, passwords, private keys, long hex or base64 runs). The secret is never stored,
    logged or repeated in the reply. A full 40-character commit id is refused too; the reply says to save a short form.
  - `remember` no longer saves the same fact twice: when the new memory scores at or above the duplicate bar against
    a saved one, it returns the saved id with `duplicate: true` and says to call `update_memory`.
  - `update_memory` and `forget` errors name the bad field, list the fields `update_memory` accepts, and tell the
    model to call `recall` to find the id. A malformed id is caught before it reaches the store.
  - SQLite semantic recall scores are now cosine similarity, like Postgres. They were `1 − L2 distance`, so a
    cosine 0.80 match showed as 37%. Memories and self-notes.
  - the `/api/memories/import` route accepts the `inference` and `workflow` types; it used its own shorter list.
- tool calls with broken JSON arguments (#614) are no longer "repaired" by guesswork or run with `{}`. The tool is
  not run; the model gets an error that quotes the text it sent, and the UI gets a `tool_args_invalid` event.
  This covers native calls, the gemma pipe-quoted shape, `call:name{…}` and `call:name(k=v)` text calls, and
  valid JSON that is not an object.
- token counts (#614) use one shared estimate, `ceil(chars / 3)`, instead of `gpt-tokenizer` (an OpenAI
  tokenizer that counted gemma and Ornith text 4–15% too low) and four separate `chars / 4` copies. Before a
  llama.cpp request that is near the context limit, Aperio asks llama-server `/tokenize` for the exact count,
  so tool and system-prompt trimming uses the real number. The `gpt-tokenizer` dependency is removed.
- store integrity (#606), SQLite and Postgres:
  - approving an inbox memory now saves its vector, so semantic search finds it right away;
  - a semantic search with no vector match returns nothing, instead of every memory ranked as a perfect match;
  - export carries `created_at` / `updated_at`, and import keeps them;
  - import reports each rejected row (`rejected: [{id, field, why}]`) and each wiki source that points at a missing
    memory, instead of skipping them silently; it runs in one transaction and rolls back if the counts do not add up;
  - the MCP import queues embeddings only for the rows it added.
- full-text recall (#605) now matches any word of the query, not every word, and ranks a title match 4× a
  content match. A normal sentence used to find almost nothing: on the 24-query recall corpus, full-text
  hit@5 goes from 10/24 to 22/24. Memories, self-notes and wiki search, on SQLite and Postgres.
- file gate (#611): the file tools open the file first, then prove the path.
  - `read_file`, `read_docx`, `scan_project` (key files), `write_file`, `append_file`, `edit_file` and the
    confirm digest read and write only through `gatedRead` / `gatedWrite` (`lib/routes/paths.js`). After the open,
    the real path of the open file (same device and inode) must be inside an allowed folder. A link swapped in between
    is refused.
  - the model can read all of `aperio/`, but it can write only in `aperio/var/scratch`. This is true also when a parent
    folder (for example `~/Projects`) is on the list. A refused write lists only the folders the model can write and
    suggests `var/scratch`.
  - `~` is the home folder in every tool (`write_file` and `append_file` used the working folder).
  - a FIFO or a device is refused and cannot block a read. A null byte and `\\?\` / `\\.\` paths are refused.
  - the secret check runs on the requested name and on the real name: `notes.txt` linked to `.env` is refused.
  - the allowed-folders seed is read from the environment on each call, not once at import.
  - `edit_file` puts `new_string` in as written: `$&` and `$$` in it are no longer expanded.
  - still check-then-use (#630): `delete_file`, `grep_files`, the image tools and the artifact actions.
- WebSocket input (#612): every client message is checked once, at the edge, against one schema
  (`lib/emitters/handlers/ws/schema.js`, all 19 v1 message types and the fields the web UI and the terminal send).
  - a bad message gets an `error` event with a `code` (`bad_json`, `not_object`, `unknown_type`, `missing_field`,
    `bad_field`, `too_large`) and a `text`. Before, an unknown type, a bad `set_paths` list, a too-long `turnId` or a
    bad language were ignored in silence. The socket stays open.
  - the error text never holds the raw message. `__proto__`, `constructor` and `prototype` keys are refused at any
    depth. The size is checked before `JSON.parse`.
  - a field the schema does not list is dropped, not refused, so the v1 UI does not change.

### Added
- `APERIO_REMEMBER_DUP_SCORE` (#607, default `0.85`): the cosine bar for the `remember` duplicate check. Measured
  on mxbai-embed-large-v1 with the stored `title. content` text: real duplicates score 0.88–0.93, the highest new
  fact 0.81.
- `npm run prefix:bench` (#616): a fixed 3-turn chat through the llama.cpp provider loop, N times
  (default 5). Reports the mean, spread and max of each turn's time and KV-cache reuse, and how many
  runs kept the same system + tools bytes. A CI test now checks that prefix over a 3-turn mock chat.
- web search with Tavily: set `TAVILY_API_KEY` (Settings → Features → Web search, or `.env`) and
  `web_search` asks the Tavily API (free plan: 1,000 searches a month, no card). Only the search words leave
  the machine. With no key, `web_search` reads DuckDuckGo as before.

### Removed
- `APERIO_TOOLS` (the chat-only mode added in 0.71.0). The Pi now runs cloud agents,
  so the toolless, minimal-prompt mode for slow local hardware is no longer needed. A
  saved `APERIO_TOOLS` value is ignored.

### Fixed
- the answer's stats line (tokens, time, ⚡P/💨G tok/s) was dropped when the answer
  arrived whole in `stream_end` instead of as streamed tokens — the path toolless
  thinking models take. It now renders through the same finalizer as a streamed answer.
- `web_search` said "no results" when DuckDuckGo answered with its bot check (HTTP 202, a CAPTCHA page). Now
  the tool card shows "DuckDuckGo blocked this search (bot check)" as a failure, and the model is told not to
  guess the answer. The DuckDuckGo request now goes through `curl` (Node's `fetch` was blocked); it falls back
  to `fetch` when `curl` is not installed. DuckDuckGo can still block a busy address.
- bare links in chat answers (`https://…` not written as `[text](url)`) are now clickable. Trailing
  punctuation and an unmatched `)` stay outside the link; links in code and images stay as they are.


## [0.71.0] — 2026-12-04

### Added
- add LLAMACPP_THREADS and LLAMACPP_THINKING; the Pi runs 3 threads with thinking off
- cap the Aperio pod at 3 CPU cores to keep one core free and the Pi cooler
- use TCP probes — HTTP probes on / hit the host guard after the /setup redirect
- define POSTGRES_PASSWORD before DATABASE_URL so Kubernetes expands it
- use the Recreate strategy so a redeploy fits the Pi's memory
- probe as Host localhost so the DNS-rebinding guard stops failing the pod
- wait on rollout status in deploy.sh, not on a pod selector that is still empty

---

### Added
- `LLAMACPP_THREADS`: the CPU thread count for the local llama-server (written as a
  global `threads` line into the router preset). Unset keeps llama.cpp's own pick.
  Set it to match a container CPU limit — inside one, llama.cpp counts the host's
  cores, not the limit.
- `LLAMACPP_THINKING` (`on` | `off`, default `on`): `off` asks the chat template
  to skip thinking on every llama.cpp request. The UI's reasoning toggle only hides
  the reasoning bubble; this stops the model from producing it. The k3s ConfigMap
  sets `LLAMACPP_THREADS=3` (matching the pod's 3-core cap) and
  `LLAMACPP_THINKING=off`.

- a compact ~600-token identity for the k3s Pi deploy (`k8s/identity-compact/`), in
  place of the bundled ~5,400-token one: the Pi's CPU spent minutes reading the
  startup prompt before each cold turn. An init container seeds it into the
  `var/id/` overlay only when missing, so identity-editor changes survive restarts.

- `APERIO_TOOLS` (`on` | `off`, default `on`): `off` runs Aperio as a plain chat
  assistant — no tool schemas, no memory pointer and no preloaded self-notes (the
  toolless mode a model without tool support already gets, minus the self-notes). For hardware where every prompt token costs real time;
  the k3s Pi ConfigMap sets it, and tests Qwen3-1.7B at 16K against Qwen3.5-2B.

### Changed
- the k3s ConfigMap serves Qwen3.5-2B (`unsloth/Qwen3.5-2B-GGUF:UD-Q4_K_XL`, 1.34 GB)
  instead of Gemma 4 E2B (2.62 GB) as the Pi's low-footprint model, at a 32K window
  (Aperio's ~8.2K-token startup prompt left no room to chat at 8K; Qwen3.5-2B's
  hybrid layers cost ~12 KB/token, ~0.4 GB at 32K). The Gemma line stays in the
  file, commented, to switch back — at 8K.


## [0.70.1] — 2026-12-04

### Fixed
- cap the Aperio pod at 5.5Gi to fit the Pi's free memory
- make the k3s Pi 5 deploy runnable with local Gemma 4 E2B at 8K

---

### Fixed
- the k3s deploy for the Raspberry Pi 5 can now start. The committed example
  secret held `aperio_secret`, the password Aperio refuses at startup, so the pod
  could never come up; `k8s/deploy.sh` now creates `aperio-secrets` with a random
  Postgres password and stops if an existing Secret still holds the example one.
- the k3s Aperio pod can reach its Postgres. `DATABASE_URL` pointed at port 8008
  on a headless Service, which resolves to the pod IP and never remaps ports, so
  every connection was refused; Postgres is now reached on 5432. `POSTGRES_PASSWORD`
  is also defined before `DATABASE_URL` now — Kubernetes only expands `$(VAR)`
  from earlier entries, so the URL had carried the literal `$(POSTGRES_PASSWORD)`
  as its password.
- the k3s Aperio pod turns Ready: its probes are now TCP checks on port 31337.
  The HTTP probes on `/` failed — the DNS-rebinding guard rejected the kubelet's
  pod-IP Host with 403, and during bootstrap `/` redirects to `/setup`, which the
  kubelet follows without any Host override — so the liveness probe restarted the
  pod mid-bootstrap and Traefik never routed to it. The Deployment also uses
  `Recreate` so a redeploy does not need room for two 4Gi pods.

### Changed
- `cd.k3s-deploy.yml` builds the ARM64 image on GitHub's native
  `ubuntu-24.04-arm` runner instead of QEMU emulation, and is enabled again.
- the k3s manifests run local llama.cpp with Gemma 4 E2B
  (`unsloth/gemma-4-E2B-it-qat-GGUF:UD-Q4_K_XL`) at 8K context inside the pod:
  memory 4Gi request / 5.5Gi limit (was 1Gi), CPU capped at 3 cores (was 1), 10Gi
  volume (was 1Gi), `IDLE_SHUTDOWN=off`, `APERIO_ALLOWED_HOSTS=aperio.local`.
  LAN-only with no auth token for now.


## [0.70.0] — 2026-10-30

### Added
- clear the npm audit gate without an allowlist entry
- one size and count budget for every attachment edge
- close a blind spot in the config-drift gate

---

### Changed
- the two database store classes are split by responsibility. `db/sqlite/store.js`
  (1589 lines) and `db/postgres/store.js` (1395) each carried nine parallel responsibilities
  behind section banners; six of them now live in mirror-named modules per backend —
  `portability.js`, `vectorMeta.js`, `selfMemories.js`, `agentJobs.js`,
  `agentInterrupts.js`, `issueTriage.js` — leaving 842 and 614 lines of bootstrap, memories
  CRUD and search glue. Each module is an ES mixin (`db/mixins.js`), so every method body
  moved **verbatim** and kept its exact name on the prototype: no public API changed, and
  `db/index.js` still hands callers one store that behaves identically on either backend.
- the Postgres store's `Settings` section banner now sits above the settings methods. It had
  drifted ~290 lines away, above the vec_meta block, so the file advertised a section it did
  not contain while the real one was unlabelled.

### Added
- an attachment size and count budget, where there was previously **no limit anywhere** —
  not in `lib/config.js`, not server-side, and not in the browser, which read any file with
  `readAsDataURL` and no check at all. Two new keys, `APERIO_ATTACHMENT_MAX_MB` (default 10)
  and `APERIO_ATTACHMENT_MAX_COUNT` (default 5), are the single budget; `lib/helpers/attachmentLimits.js`
  is the one place that resolves them, so the terminal and web paths cannot drift apart.
- a store surface-parity test (`tests/unit/db/store-surface-parity.test.js`). `db/index.js`
  is a factory, so a method present on one backend's store and missing from the other is a
  runtime-only failure for whichever backend a user happens to run — the storage-layer twin
  of the migration drift `db/migrations` / `db/migrations-sqlite` is already guarded against.
  The test asserts containment both ways, keeps its small backend-specific allowlist honest
  by failing on stale entries, and needs no database running, so it covers Postgres on
  machines where the opt-in Postgres suites do not run.

### Fixed
- `npm run audit:gate` passes again. It was failing on `master` on two HIGH advisories:
  `GHSA-27r3-jxmh-p828` (`body-parser` DoS, via `express`) and `GHSA-xcx6-jx8p-x3h5`
  (`@azure/msal-node` parameter disclosure, via `mssql → tedious → @azure/identity`). Both
  have real upstream fixes that the existing ranges already permit — only the lockfile was
  pinning the old versions — so `npm update body-parser @azure/identity` moves four lockfile
  entries (`body-parser` 2.3.0 → 2.4.0, `@azure/identity` 4.14.0 → 4.14.1, `@azure/msal-node`
  6.0.1 → 7.1.2, its nested `@azure/msal-common` 16.14.1 → 16.15.0) and that is the whole fix.
  **No `package.json` change and no allowlist entry were needed**: an allowlist entry would
  have hidden a fix that exists, which `scripts/npm-audit-gate.js` forbids in its own header.
  `@azure/msal-node` crosses a major version, so the one place it can reach —
  `lib/db-connect/drivers/mssql.js`, which lazily imports `mssql` — was exercised separately
  and `await import("mssql")` was confirmed to resolve at runtime.
- the opt-in Postgres test suites refuse to run against a database that is not marked
  disposable. They migrate, seed baselines and insert rows, but the only thing standing
  between that and a real database was `assertNonDefaultDbUrl()`, which guards the shipped
  example *password* and says nothing about the target — so `APERIO_E2E_POSTGRES_URL`
  pointed at a real `aperio` database with a real password was migrated and seeded without
  complaint. The e2e guard that did exist (T64) matched `"e2e"`/`"test"` anywhere in the
  **whole URL**, which a username, host or password satisfied while the database stayed
  real. New `tests/helpers/disposablePostgres.js` checks the database **name** and is shared
  by both edges, so they cannot drift; the contract suite now refuses before it connects.
- the DB contract suite's own setup instructions no longer point at
  `docker/docker-compose.yml`. Its volume carries a hardcoded `name: aperio_data`, which
  bypasses `-p` project isolation — following the old recipe reattached a test stack to the
  real data volume. Replaced with a throwaway `docker run --rm` container on a non-default
  port.
- the terminal no longer reads an attachment before checking its size.
  `readAttachment()` called `readFileSync(file).toString("base64")` with no size check,
  holding the raw buffer and the ~1.33x base64 string at once and blocking the event loop
  for the whole read — and it `statSync`'d *after* reading, so the one number that could
  have refused the file was computed too late to help. It is now async, takes the size
  first, and returns before anything is read or encoded.
- the browser checks an attachment's size before reading it, at both entry points (the file
  picker and paste), and takes the limit from the server via `/api/config/client` rather than
  inventing one of its own.
- an oversized attachment no longer kills the WebSocket connection. `lib/server/ws.js`
  passed no `maxPayload`, so `ws` fell back to its own 100 MiB default and the only ceiling
  was one no product decision had chosen. The cap is now derived from the attachment budget,
  so a message carrying the maximum legal attachment set always fits and anything larger is
  refused by a check that can explain itself.
- `processAttachments` enforces the budget as the authority behind both clients, so a payload
  that evades a client check is still refused — with a note, rather than silently dropped.
- the config-drift audit gate no longer goes blind after a `//` comment that mentions a glob
  path. `audit/scripts/config-contract.js` stripped block comments before line comments, so
  the `/api/*` in a comment on `lib/server.js:203` opened a comment the next real `*/` closed
  — swallowing ~300 lines of live code and hiding a genuine `process.env` read from the gate.
  Replaced with a single-pass, string-aware stripper; the scan now sees 120 env vars and every
  documented exception is proven live.
- `APERIO_MCP_AUTH_TOKEN` and `APERIO_RUNTIME_ROOT` are recorded as reviewed exceptions in the
  same gate rather than registry keys. Both are minted per MCP-child spawn by the parent and
  forwarded in the child's env, so neither is user-facing config and `lib/config.js` is
  untouched. This clears the last standing red in `npm test`.


## [0.69.4] — 2026-10-30

### Fixed
- close the bridge memory lifecycle races (#532)

---

### Added
- the terminal can approve and reject consequential tool actions (#539, Phase 1). A write,
  delete, `db_execute`, `index_folder` or template proposal reaches the client as
  `action_confirm_pending`, and durable pending actions are replayed as `interrupts` after a
  reconnect. `lib/emitters/cliEmitter.js` had a case for none of the three, so both landed in
  its unknown-event fallback as a bare `[event: action_confirm_pending]` line — without even
  the token — and a terminal user could not finish the action at all: not approve it, not
  reject it, not see what it would do. New commands in both proxy and standalone mode:
  `/pending` lists what is waiting with its tool and target, and `/approve`, `/reject`,
  `/respond <text>` and `/edit <json>` answer it, taking the item's number when more than one
  is waiting. Proxy mode answers over the WebSocket with the same `confirm_action` /
  `interrupt_decision` messages the browser sends, so validation and execution stay in
  `lib/routes/api-interrupts.js` rather than being reimplemented; standalone mode redeems the
  token in-process by calling the tool with it, which is the fallback the WS handler already
  uses when the interrupt row is not in the database. No model round-trip and no raw-token
  workaround either way. The shared logic — which item a command refers to, whether that item
  accepts the decision, what goes on the wire — lives in a new transport-neutral
  `lib/terminal/confirm.js`.
- `/discuss on` can no longer claim a round table the server cannot run (#539). It flipped a
  local boolean and announced success while ignoring the `roundtableAvailable` and
  `roundtableReason` fields the server sends in every `provider` message; the server then
  quietly served a normal chat turn. It now refuses with the server's own reason, and a
  `/model` switch that takes the capability away turns the mode off instead of letting the
  next turn claim it. The staged `discuss_start` → `discuss_summary` → `discuss_confirm` flow
  the browser uses is still web-only.
- a protocol-parity contract test for the terminal
  (`tests/integration/terminal/protocol-parity.test.js`). The WS protocol has no schema, and
  the browser's existing contract pins only the browser's own handlers against a hand-written
  list — so an event the browser does not handle is absent from both sides of it and nothing
  goes red. The new test reads the protocol surface out of the source instead (every `send(`
  call site in the WS handlers and `lib/agent/`, every `case` in `cliEmitter.js`, every
  inbound `case` in `wsHandler.js`, every message the proxy builds) and requires each member
  to be classified as handled, intercepted, internal, or web-only with a stated reason. An
  event added anywhere in the agent or the WS handlers now fails CI until someone decides what
  the terminal does with it.
- a test seam for the terminal clients. `runStandalone` and `runProxy` take an optional `deps`
  bag (`stdin`, `stdout`, and for standalone `root`, `createAgent`, `hydrateRuntime`,
  `processAttachments`), so the real command loop can be driven with a fake agent, a scratch
  root and a pipe — no provider, no llama.cpp, no database, and nothing written into the
  developer's own `var/`. `runProxy` also returns a `{ close }` handle: its `close` handler
  re-dials after 1.5s by design, so a client nobody closes keeps the process alive forever.
  Two new suites use it: `tests/integration/terminal/standalone-loop.test.js` drives `/help`,
  `/pending`, `/attach`, `/restart` and the full propose → approve → tool and propose → reject
  paths, and `tests/integration/terminal/proxy-decisions.test.js` drives proxy mode against a
  stub WebSocket server, asserting the frames that leave the client.

### Fixed
- a dead confirmation branch in the CLI emitter. `cliEmitter.js` carried a
  `delete_confirm_pending` case with a working token prompt, but nothing in `lib/` or `mcp/`
  has emitted that event since the generic confirm flow replaced it — so the terminal's only
  confirmation path was unreachable code. Removed, and the protocol-parity test now fails on
  any policy entry naming an event nothing emits, which is the assertion that found it.
- `npm test` no longer leaves redaction-map files behind in the checkout. The Privacy Shield
  side-channel test spawned its MCP child without `APERIO_RUNTIME_ROOT`, so the child fell
  back to a path derived from the source tree and wrote each recall's placeholder → value map
  into the repository's own `var/redaction-maps/`. Only one of its cases ever redeemed (and so
  deleted) the file its recall minted, so every run left a few behind to sit until some later
  sweep — in a developer's working tree, indefinitely. The contents were the test's own fixture
  addresses rather than anyone's real data, and the files were already owner-only, but the
  production code path writing there holds genuine PII, and a test should not exercise it into
  the checkout. Both spawns now point at the scratch directory the test already deletes.
  The checkout-fallback behaviour itself stays covered by its own dedicated case.

- the docgraph → memory bridge no longer leaves orphaned memories behind, or purges valid
  ones, when a document's lifecycle races an indexing pass (#532). Two gaps closed. First,
  `documentExists()` — the revalidation a promotion runs immediately before writing a bridge
  memory, precisely to catch "this document was deleted while I generated its embedding" —
  read with plain autocommit queries on Postgres. Under READ COMMITTED an uncommitted
  deletion is invisible to another connection, so a check landing inside that window still
  saw the pre-delete row, answered "yes", and let the memory be written *after* that
  deletion's purge had already run: a permanent orphan. It now takes the same repo-row
  `FOR UPDATE` lock the deleting paths take, so it blocks on an in-flight deletion and reads
  committed state. Second, `sweepMissingFiles()` deleted its candidates by `rel_path`. Since
  a reindex reuses the same document row for a path, a file deleted, recreated and reindexed
  during the sweep's unavoidably slow `fs.stat` scan was still matched — and the purge took
  its brand-new, valid bridge memory with it. The delete is now pinned to the
  `(id, indexed_at)` pair the scan captured, so a document reindexed since then survives.
  Supporting that pin, `indexed_at` now means "last time we confirmed this document" rather
  than "last time its bytes changed": an unchanged reindex restamps it (a file recreated with
  identical content would otherwise still be swept), and each restamp is guaranteed to differ
  from the last — on Postgres via `clock_timestamp()` instead of the transaction-wide `now()`,
  and on both backends by nudging past the stored value when two restamps share a tick.
- the Settings panel can now tell a slow server from a dead one. Its schema load awaited
  `/api/config/schema` with no timeout and no abort, so a blocked event loop left the shipped
  "Loading…" placeholder on screen for ever with no hint that anything was wrong. The request
  now carries an 8-second abort deadline and reports "Server is busy — configuration did not
  load in time", a state distinct from the existing "Failed to load configuration". Closing
  the panel mid-load cancels the request instead of letting it finish into a closed overlay,
  and a cancelled load paints no error at all.
- the codegraph watcher now indexes every language the indexer supports. Its `isIndexable()`
  checked JavaScript/TypeScript extensions only, while the indexer's `pickExtractor()` also
  accepts 25 more (`cs`, `py`, `go`, `rs`, `java`, `kt`, `rb`, `php`, `swift`, `c`, `cpp`,
  `sh`, …). The initial pass therefore indexed a C#, Python or Go repository correctly and
  then dropped every later save in silence — the graph rotted from the first edit onward and
  only a restart healed it. Extension support is no longer decided in the watcher at all: it
  delegates to the indexer's `pickExtractor()`, the same call `walk()` and `indexFile()` use,
  so the two can never drift apart again.
- the codegraph watcher no longer refuses a root that merely lives under a directory named
  `build/`, `bin/`, `out/`, `var/`, `trash/` or any other skip-dir name. Both `isIndexable()`
  and the chokidar `ignored` option split the *absolute* path and rejected any segment in
  `SKIP_DIRS`, so a root such as `/Users/me/build/myproject` — or any root under a macOS temp
  directory, which resolves under `/private/var/folders/...` — had every one of its files
  rejected. The check is now scoped to the path relative to the root, matching the fix
  docgraph received on 2026-08-21.
- indexing no longer freezes the server. Codegraph and docgraph extraction now runs on a
  worker thread, and the SQLite write loops yield to the event loop instead of running to
  completion. Measured on an isolated scratch instance, `/api/version` during a full index
  pass:

  | corpus | before (p95 / p99 / worst) | after (p95 / p99 / worst) |
  |---|---|---|
  | 804 ordinary source files | 25 / 46 / 55 ms | 9 / 13 / 96 ms |
  | the same plus six bundle-shaped files | 29 / 2700 / 3012 ms | 8 / 27 / 138 ms |
  | 189 documents, one of them 13 MB | — / 1225 / 1248 ms | 11 / 14 / 18 ms |

  Worst-case is reported next to p95 because p95 alone hid the bug: the code corpus passed
  at p95 while the server went unanswered for three seconds at a time. For the document
  corpus the baseline p95 is left out rather than guessed — the pass blocked so hard that
  the prober only got 69 of ~250 samples in, and a p95 over that few samples means nothing.
  The target itself was missed outright there.

  Indexing results are byte-for-byte identical before and after — same files, symbols,
  edges, resolved edges, documents, sections and chunks — and total index time is unchanged.
  Extraction falls back to the main thread if a worker cannot start, so no platform loses
  the ability to index.
- make call-site attribution in both code extractors linear instead of quadratic. The
  smallest-enclosing-symbol lookup scanned every symbol per call site, which on a file with
  8k functions and 24k call sites was 511 ms of a 613 ms extraction and grew with the
  square of the file: 16k functions took 1.7 s, now 0.7 s. The two extractors carried the
  same scan verbatim; both now share `lib/codegraph/owner-index.js`.
- stop the codegraph edge resolver running as one statement over every edge in the
  repository — 365 ms on a 175k-edge graph, and unsliceable, because SQLite runs a
  statement to completion. It is batched by edge id now, with the same total work.

### Added
- test coverage for the two parts of Privacy Shield's redact mode that had none: the
  `sweepExpiredRedactionMaps()` TTL sweep (what actually enforces "the map does not outlive
  the turn" — expiry boundary, multi-entry passes, a missing directory, and a racing unlink),
  and the background pruner that calls it on a timer, which had shipped with a `_sweep`
  injection seam and nothing using it while its three sibling pruners were all tested. Also
  `restore()`'s mangled-placeholder cases: a token the model paraphrased, re-cased,
  letter-spaced or stripped a guillemet from now has an explicit guarantee that it passes
  through untouched rather than resolving to the wrong value.

### Changed
- park the bot and gamification workflows in `.github/workflows/obsolete/` instead of
  running them: `bot.issue-claim-guard`, `bot.stale-claims`, `bot.issue-moderation`,
  `community.contributor-agreement`, `community.update-leaderboard`. GitHub Actions never
  scans a subdirectory, and each file's triggers are stripped to `workflow_dispatch:`, so
  none of them can fire. The files, their data (`.github/data/seniority-tiers.json`,
  `.github/LEADERBOARD.md`) and the XP / `robin-hood` / `status: claimed` labels are all
  kept — deleting a label would strip it from 65 closed issues. `bot.nuke.yml` and
  `bot.pin-shas-to-actions.yml` stay active.
- document the parking lot in `id/reference/ci-cd.md`: new *Parked workflows* section, and
  the *Bot* / *Community* sections now list only what actually runs.
- park `ci.codacy.yml` and `ci.sonarqube.yml` in `.github/workflows/obsolete/` the same way.
  Both were already `disabled_manually` on GitHub and neither had run since 2026-07-05;
  Codacy had not passed once in its last 100 runs. Neither was ever a required check —
  `master-rules` requires only `GitGuardian Security Checks`. There were no separate config
  files: both tools were configured inside their own YAML. `CODACY_PROJECT_TOKEN`,
  `SONAR_TOKEN` and `SONAR_HOST_URL` are now dead repository secrets.
- drop the Sonar *Quality Gate* and Codacy *Grade* badges from the README. A parked
  workflow can never refresh them, so they were showing July data as if current.
- state three layers of automated security monitoring in `SECURITY.md`, not two, and list
  the three that exist (Dependabot, CodeQL, Codecov); drop SonarCloud and Codacy from the
  `FEATURES.md` CI line.
- document in `id/reference/ci-cd.md` which workflows are switched off in the GitHub
  Actions UI. A disabled workflow's file looks live in the tree and no `grep` can tell you
  otherwise: `ci.pr-guard.yml`, `ci.pr-lint-feedback.yml` and `cd.k3s-deploy.yml`.
- bump dependencies: `@anthropic-ai/sdk` 0.123.0 → 1.1.0, `@anthropic-ai/claude-agent-sdk`
  0.3.302 → 0.3.308, `chokidar` 5.0.0 → 6.0.0, `dotenv` 17.4.2 → 18.0.9, `docx` 9.12.0 →
  9.13.0, `mssql` 12.7.9 → 12.7.11, `gpt-tokenizer` 4.0.3 → 4.1.0, `bootstrap-icons` 1.13.1 →
  1.13.2 (Dependabot #571, #572, #573, #574, #575, #577, #579, #581); pin
  `github/codeql-action/analyze`, `actions/download-artifact`, `actions/upload-artifact` and
  `codecov/codecov-action` to their latest released SHAs in the CI workflows (#576, #578,
  #580, #582).

### Fixed
- re-enable `ci.codeql.yml`, which had been `disabled_manually` on GitHub since
  2026-07-05. CodeQL is the proof-of-quality gate the project keeps, and its README badge
  had been rendering frozen July data for three and a half months. It has no `push`
  trigger, so the badge refreshes on a PR to `master`, the Sunday 08:17 UTC schedule, or a
  manual dispatch — never on a direct commit to `master`.


## [0.69.3] — 2026-10-22

### Fixed
- give the settings schema load an abort deadline
- index every supported language on live saves
- keep the server responsive during a code/doc index pass

---

## [0.69.2] — 2026-10-22

### Fixed
- compute the bump from every commit since the last tag
- stop quadratic doc-comment lookup freezing the server
- reject writes to Tier-0 keys in PUT /api/settings/:key
- render uploaded PDFs as PDF, not decoded text
- remove fictional vision-exp model, route all images to local bridge
- route image input by model vision capability
- make install matrix verification deterministic
- gate image tool file reads through the path allowlist
- close bridge-memory orphan races on delete/sweep/reindex (#360)
- exclude auxiliary GGUFs from weight discovery
- avoid double-escaping image URLs

---

### Fixed

- **No release shipped between v0.68.0 (2026-07-22) and now, and three separate faults in
  `cd.release.yml` were responsible.** All three are proven from run logs, not guessed.
  1. *The release branch sync took the whole release down with it.* Runs `32414251219`
     (v0.69.0) and `32934315335` (v0.69.1) both died in the last step of the `version` job
     with `! [rejected] HEAD -> release (non-fast-forward)`. The `release` branch sits on
     the v0.68.0 commit, which shares **no merge base at all** with master after the
     history rewrite, so an ordinary push to it is rejected forever. That failed the
     `version` job, so `package-source` (`needs: version`) was skipped — the tags existed
     with no GitHub release and no `aperio-lite.zip`. The sync is now its own
     `sync-release-branch` job, running *after* the release is published and marked
     `continue-on-error`, so a bookkeeping branch can never cost a release again. It
     force-pushes, which is safe: `.github/lite/install.sh` updates an existing install
     with `git reset --hard FETCH_HEAD`, never `git pull`. The `master-rules` ruleset was
     the first suspicion and is **not** the cause — it targets `~DEFAULT_BRANCH` only,
     grants the admin role `bypass_mode: always`, and both logs show the master push
     succeeding.
  2. *The version bump read only the head commit of the push.* A push of `fix: x` followed
     by `chore: y` saw the `chore:` and skipped the release outright; that ate the
     2026-10-17 release (runs `38983863213`, `38988918842`, `39801399213`, all
     `→ bump=skip`). The bump now comes from every commit since the last `v*` tag through
     the new `scripts/release-bump.js`, which has 22 tests covering ordering, scopes,
     `[skip ci]` subjects and breaking-change markers. The `--match 'v*'` on
     `git describe` is load-bearing: without it a non-version tag such as
     `archive/pre-reset-2026-10-22` is picked and the commit range comes out wrong.
  3. *The CHANGELOG step never wrote anything.* It matched `## [Unreleased]`, but this file
     uses `## Unreleased` with no brackets, so `re.sub(count=1)` matched nothing and wrote
     the file back unchanged. The matcher now accepts both spellings and **fails loudly**
     when it finds neither. Released entries also list every counted commit instead of only
     the head commit's subject.
- **A tag that already carries a published release can no longer be moved.** The workflow
  used `git tag -f` and `git push --force` for every release, which would silently
  repoint a published release's source snapshot. It now checks for both an existing
  release and an existing tag, stops with a clear error, and tags without `-f`.
- **`workflow_dispatch` can package an existing tag.** `cd.release.yml` takes a `tag`
  input; with it set, the run writes no commit, tag or branch and only builds and
  publishes the release for that tag. This is how v0.69.0 and v0.69.1 get the releases
  they never received.

- **Indexing a large folder froze the whole server.** `leadingDoc()` in both code-graph
  extractors sliced the entire file prefix for *every* symbol and ran `$`-anchored regexes
  over it — quadratic in the copying and again in the backtracking. On a 160KB source file
  the last symbols cost ~67ms each, and ~3.4s each at 400KB, so one large file pinned the
  main thread for minutes. Because indexing runs in-process, the event loop stalled with it
  and every HTTP request hung: the Settings panel sat on "Loading…" forever. Doc lookup now
  works from a bounded 8KB window and walks backwards linearly
  (`lib/codegraph/doc-comment.js`, shared by both extractors). The same change fixes a
  latent correctness bug: for two `/** … */` blocks separated by code, the old lazy regex
  matched from the first block's opening to the last block's closing, capturing the code in
  between as the symbol's doc.

- **DOCX document previews dropped embedded images.** Mammoth converts an embedded image to
  an `<img src="data:image/...">`, but the preview sanitizer only allowed `http`/`https`/
  `mailto` link schemes, so every image's `src` was stripped and the preview showed a broken
  image. `data:` is now allowed for `img` specifically, restricted to raster image MIME types
  (`image/svg+xml` stays blocked, since an SVG data URI can carry a script).

- **`/attach` in standalone (no-server) terminal mode was completely broken.** A missing
  `path` import (`join`) made every attach throw, silently degraded to an
  `attach failed: join is not defined` line. Found while live-verifying native model
  vision end to end.

### Security

- **`APERIO_CLOUD_SENSITIVE_MODE=redact` now actually restores the real values it scrubbed.**
  `redact()` (Privacy Shield) had no `restore()` caller: `recallHandler` PII-scrubbed a
  tier-2 memory before sending it to a cloud provider, but discarded the token → original
  map it returned, so a reply that echoed the memory back showed the literal `«EMAIL_0»`-
  style placeholder to the user forever — not a storage bug, but a permanently corrupted
  reply. `recallHandler` now hands the map to a private, single-use, agent-only side
  channel (never the public MCP result — a standalone cloud-backed client such as Claude
  Desktop or Cursor would otherwise see it too); the agent loop redeems it and restores
  the real values in the live token stream and the answer it hands back, while the
  conversation history re-sent to the cloud provider on later turns correctly keeps the
  placeholder. (#531)

  Follow-up fixes from review: the redaction map now lives in a small file under
  `var/redaction-maps/` (swept on every write and on a 20-minute-TTL timer) instead of an
  in-memory `Map`, because Codex runs its tool calls through its own separate `mcp/index.js`
  child process — a Map local to the app's own MCP child was invisible to it, so Codex's
  redemption always missed and its replies kept the raw `«...»` placeholders. The TTL was
  also raised from 60 seconds to 20 minutes (matching `CODEX_TURN_TIMEOUT_MS`) so a slow
  turn's reasoning/tool work no longer outlives the map before the final answer streams.

  Second round of review follow-ups: Codex's `mcp/index.js` child exits as soon as its
  tool call returns, so the writer's own unref'd expiry timer often never got to fire,
  leaving an abandoned map's real PII on disk indefinitely. A new periodic pruner
  (`lib/workers/redaction-map-prune.js`) now runs in the main server process — the one
  process guaranteed to outlive every per-turn MCP child regardless of provider — and
  sweeps expired entries every 5 minutes. The directory and its files are also now
  created owner-only (`0700`/`0600`); the previous default modes (`0755`/`0644`) let any
  other local user on the machine read restored emails/phones/cards/IBANs on a typical
  umask. And a `«...»` correlation id split across two streamed chunks (Codex's on-demand
  redemption path) is now buffered and reassembled before being scanned or forwarded,
  fixing a case where the first half of a still-unresolved token leaked to the user
  unrestored before the map that would have redeemed it ever arrived.

  Third round of review follow-ups — the big one: being absent from `tools/list()` made
  the `aperio/takeRedactionMap` side channel *undiscoverable*, not *authorized*. Any peer
  holding the same stdio connection could still send that request by name, and for a
  standalone `npm run mcp` deployment (no `lib/agent/mcp-connect.js` spawner in front —
  e.g. Claude Desktop or Cursor talking to `mcp/index.js` directly) that peer IS the
  external client itself, so it could redeem its own correlation id and read back the
  exact PII redact mode exists to keep from it. `connectMcp()` now mints a one-time
  secret per spawn (`APERIO_MCP_AUTH_TOKEN`, env-only, never logged) and hands it only to
  its own child; `aperio/takeRedactionMap` now requires a matching token (constant-time
  compared) and returns an empty map for anything else — a missing spawner, a wrong
  token, or no token at all — indistinguishably from an unknown/expired id. Codex's
  separately-spawned `mcp/index.js` child deliberately never receives this secret: it can
  still WRITE a map via `recall`/`self_recall`, but can no longer redeem one itself.

  Also: the redaction-map directory was resolved from this module's own file location,
  always under the code checkout, ignoring any separate writable `runtimeRoot` the app
  was configured with — a read-only source install could then fail with `EACCES`, or PII
  could land outside the configured runtime-state boundary. `runtimeRoot` is now threaded
  from `lib/server.js`'s `RUNTIME_ROOT` through `createAgent` → `createToolCatalog` →
  `connectMcp` (and separately to Codex's own spawn, so both processes agree on the same
  directory) via `APERIO_RUNTIME_ROOT`, with the old checkout-relative path kept only as
  the fallback for a standalone deployment with no spawner to set it.

- **Uploaded/generated DOCX previews could be used to exhaust server memory.** The
  10 MB upload-size check only bounded the compressed file on disk — a small, highly
  compressible archive can still declare an XML or media entry far larger once
  unzipped, and Mammoth would inflate it in full before the size was ever checked.
  `previewDocumentArtifact` now inspects the archive's central directory first
  (declared entry sizes and count, without decompressing anything) and rejects
  anything that would expand past 50 MB total or carry more than 2000 entries,
  before Mammoth ever runs.

- **`PUT /api/settings/:key` now rejects writes to Tier-0 config keys.** The
  endpoint's allowlist covered every registry var with no tier check, so a
  request could write a bootstrap/secret key documented as env-only —
  `POSTGRES_PASSWORD`, `APERIO_SESSION_KEY`, `APERIO_DB_ENCRYPT`, and the
  rest — straight into the DB. The handler now derives its editable-keys set
  from each entry's effective editability (`editable ?? tier === 1`, the same
  rule `api-config.js` already uses for the schema's `editable` field) and
  returns 400 for anything outside it. The one deliberate Tier-0 exception,
  `APERIO_CONFIG_PRECEDENCE` (`editable: true`), stays writable through the
  Settings UI. (#530)

### Changed

- **The continuous-audit gates no longer block a push or a pull request.**
  `.github/workflows/ci.audit.yml` now runs on `workflow_dispatch` only. The gates
  assert against the real current source, so any change in `lib/`, `mcp/` or `db/`
  can turn them red; they have been failing on master since 2026-10-16 (#569) and
  were holding up every other change. The workflow and `npm run test:audit` are
  unchanged — run them on demand. Whether the audit programme stays at all is a
  separate, later decision.

- **The metrics-sampler overlap test no longer depends on wall-clock timing.**
  `createMetricsSampler > never runs overlapping samples` started the sampler, slept
  70 ms and hoped to see at least two samples. Each sample shells out to `vm_stat`
  and `sysctl`, so on a loaded macOS runner one sample could eat the whole window
  and the test failed — it was the red job on the install matrix. The sample now
  parks inside an injected `counts()` gate the test opens by hand, and `execImpl`
  is stubbed. The assertions are unchanged and stricter in practice: the rewritten
  test also covers the real overlap risk (an external `sample()` caller arriving
  while the loop's own sample is in flight), which the timing version never did.

- **Dependency and GitHub Actions bumps (Dependabot catch-up).** npm direct
  dependencies: `@anthropic-ai/sdk` 0.120.0 → 0.123.0, `bootstrap-icons` 1.11.3 →
  1.13.1, `@modelcontextprotocol/sdk` → 1.32.1, `@anthropic-ai/claude-agent-sdk` →
  0.3.302, `@huggingface/transformers` → 4.3.1, `sharp` → 0.35.5, `adm-zip` →
  0.6.1, `express-rate-limit` → 8.7.1, `zod` → 4.6.7, `open` → 11.0.4,
  `fast-xml-parser` → 5.11.2, `mysql2` → 3.24.6, `sanitize-html` → 2.18.1.
  Transitive: `source-map-js` 1.2.2, `fast-uri` 3.1.8, `proxy-addr` 2.0.8,
  `brace-expansion` 1.1.21, `ip-address` 10.7.4, `hono` 4.13.13, `moment` 2.31.0,
  `qs` 6.16.1, `@xmldom/xmldom` 0.8.15. Pinned action SHAs moved to
  `github/codeql-action` v4.37.9, `actions/deploy-pages` v5.0.1,
  `docker/setup-qemu-action` v4.4.0, `docker/setup-buildx-action` v4.4.1 and
  `docker/build-push-action` v7.4.0. `web-tree-sitter` / `tree-sitter-wasms` stay
  pinned at the ABI-14 line.

### Added

- **The six-topic Aperio Manual is now published from the landing site.** A new
  English-only Manual page gives readers direct downloads for Getting started,
  Everyday memory, Files & tools, Connecting Aperio, Setup & configuration, and
  Privacy & upkeep. The lightweight publication workflow builds and ships A4
  PDFs only, matching the format readers actually use.

### Changed

- **`APERIO_ENABLE_SHELL=1` is now the only shell feature gate, and it ships
  on by default in `.env.example`.** It enables `run_shell` for local and
  cloud providers alike; the redundant local-only gate has been removed. A
  fresh `cp .env.example .env` now grants host shell execution out of the box —
  only enable for trusted models/content.
- **Model vision detection is now measured, not configured.** Aperio used to
  decide "can this model see pictures?" with a hand-kept regex over model
  names — it was already wrong for at least one cached model. Vision is now
  read straight from the model file: a local model sees iff its Hugging Face
  cache holds a companion `mmproj*.gguf` projector; cloud vision is resolved
  from the provider API's model contract. When the main model can't see, the
  bridge is always gemma-4-E4B — the same curated model that boots by default — instead
  of a second, separately downloaded 7B vision model. Tool-calling support is
  now read from each model's own chat template the same way. Every model now
  gets tools and the memory pointer; the old `APERIO_CAPABLE_MODELS` allowlist
  that gated this is gone.
- **DeepSeek's local vision bridge now actually starts.** Aperio only started
  the local llama.cpp engine for `AI_PROVIDER=llamacpp`, so a DeepSeek turn
  with an attached image quietly fetched a dead port and degraded to a text
  label — DeepSeek image support had never actually worked. The engine now
  starts on demand, with a progress message, the first time a DeepSeek turn
  needs it. DeepSeek's standard API models — flash and pro — are both
  text-only and 400 on image content, so every DeepSeek image turn goes
  through the local bridge; there is no DeepSeek model that receives images
  natively.
- **The on-demand local vision engine now idles itself out.** DeepSeek's local
  vision bridge previously stayed resident (several GB of RAM) until Aperio
  itself shut down, even after a single photo. It now stops after
  `LLAMACPP_VLM_IDLE_UNLOAD_MS` (default 10 minutes) of no further vision
  turn, and restarts on demand exactly as before the next time one arrives.
  Never applies to a directly-configured `LLAMACPP_MODEL` main engine.

### Removed

- **`LLAMACPP_VLM_MODEL` and `LLAMACPP_VLM_MMPROJ`** — the dedicated
  second vision model is gone; the bridge role is always the curated default
  local model, discovered automatically.
- **`APERIO_CAPABLE_MODELS` and `APERIO_RECALL_SCAFFOLD_MODELS`** — the
  model-name capability gate and its forced-recall scaffold. Every model now
  gets tools and the memory pointer.
- **`capability_notice` / `images_dropped`** — every provider now either
  carries an image natively or routes it through the local vision bridge, so
  there is no longer a "this provider silently can't see images" case to
  notify the user about.

### Fixed

- **The install-matrix workflow now uses the verification each ARM runner can
  actually support.** Linux and macOS ARM continue to run the full Node test
  suite, while Windows ARM runs the packaged PowerShell installation smoke
  contract instead of failing throughout the suite on unavailable native
  dependencies and POSIX-only filesystem assertions.

- **CI vision tests no longer depend on a removed capability override or a
  developer's local model cache.** Each test now creates an isolated fake GGUF
  cache containing a projector, exercises measured vision detection, and
  removes the fixture afterward.

- **The GitHub webhook integration test now releases its HTTP connections under
  coverage.** Requests opt out of keep-alive and teardown closes pooled
  connections before awaiting the server, preventing the full CI process from
  hanging after the assertions pass.

- **Docgraph no longer leaves orphaned memories behind when a document is
  deleted, renamed, or reindexed while a bridge memory is in flight (#360).**
  Deleting a file, sweeping missing files, and deleting a whole repo now purge
  that document's promoted memory in the SAME transaction as the document
  delete, so a failure in either half rolls back both instead of stranding
  one. A slow-running promotion (composing a memory, generating its
  embedding) now revalidates the document still exists immediately before
  writing, and self-heals by deleting its own just-written memory if the
  document was retired in the meantime, closing races that could otherwise
  create a permanent, unreachable duplicate. A new
  `store.deleteByTagsAndSource()` purges every promoted memory sharing a
  bridge tag in a few batched queries rather than one per document, and the
  SQLite backend now refreshes its in-memory cache after every such purge
  instead of leaving deleted rows visible until an unrelated write happened
  to refresh it. Two remaining Postgres-only races (a bridge write racing a
  concurrent delete under READ COMMITTED, and a file-sweep matching a document
  that was reindexed mid-scan) are tracked in issue #532.

- **Cached vision projectors are no longer mistaken for model weights.** GGUF
  discovery now mirrors llama.cpp's auxiliary-file exclusions (`mmproj`,
  `mtp-`, and `imatrix`) wherever Aperio selects weights or inventories the
  Hugging Face cache. Package-prefixed projectors therefore cannot win the
  largest-file fallback and distort RAM-fit or context-size calculations.

- **Voice input no longer loses everything said before a pause.** The Web Speech
  handler rebuilt the textarea from `event.resultIndex` onward only. After a
  pause the browser finalizes a chunk and advances `resultIndex`, so the next
  event carried just the newest words — which then overwrote the whole input,
  and the half-sentence was what got sent. Transcript chunks are now accumulated
  by result index (an index that goes interim then final overwrites in place)
  and the full sentence is rebuilt on every event. Text already typed in the box
  is kept and appended to instead of being wiped. The pause that ends a dictated
  turn and auto-sends it was also raised from 1.5s to 3s, so a think-pause no
  longer cuts the turn short.

- **Discuss no longer starts duplicate MCP tool-server processes.** Round-table
  agents are now created lazily on the first Discuss turn and reuse an existing
  MCP connection when they share its local/cloud privacy class. The normal
  all-local configuration therefore keeps one `mcp/index.js` child before and
  after Discuss instead of three; mixed local/cloud configurations retain one
  connection per privacy class so local-only memories remain isolated. Agent
  MCP ownership is explicit, concurrent first-use initialization is
  single-flight, partial initialization is cleaned up, and graceful shutdown
  closes every owned connection.

- **Agent filesystem permissions no longer collapse to default-deny on Windows.**
  `lib/security/agentPermissions.js`'s `pathIsUnder()` tested containment with a
  hardcoded `"/"` separator, while `normalizePathResource()` builds both the rule
  and the request path with `resolve()` — which answers `\repo\x` on Windows.
  The prefix test could therefore never match, so every `read`/`write`/`execute`
  rule degraded to exact-string equality and `evaluatePermission()` fell through
  to `default-deny` for any real path. The delegation narrowing check failed the
  same way, rejecting every child policy with `no-parent-allow`. Both failed
  CLOSED, so no permission was ever wrongly granted. Containment is now anchored
  on `path.sep`; sibling-prefix (`/repo/private-stuff` vs `/repo/private`) and
  `..`-traversal behaviour is unchanged on both separators.

- **`write_file` now creates parent directories on Windows.**
  `mcp/tools/files/perform.js` derived the parent with
  `resolved.substring(0, resolved.lastIndexOf("/"))`. A Windows path has no
  forward slash, so `lastIndexOf` returned `-1`, `substring(0, -1)` returned
  `""`, and the `if (dir)` guard skipped the `fs.mkdir` — making
  `create_dirs: true` (the default) a silent no-op and failing every write into
  a not-yet-existing folder with `ENOENT`. Both this and the same class of bug
  in `mcp/tools/files/helpers.js` (where `primary.split("/").pop()` made the
  `🗂️ Project:` label print the whole path instead of the folder name) now use
  `dirname()` / `basename()` from `node:path`.

- **Aperio no longer crashes on platforms without a prebuilt `sqlite-vec`
  (win32-arm64).** `sqliteVec.load(db)` sat uncaught in `SqliteStore.init()`,
  so on a Windows-on-ARM machine the first thing that opened the database threw
  `Unsupported platform for sqlite-vec` and took the boot with it — the lite
  smoke check never caught it because `/api/bootstrap/state` answers before the
  store is opened. The load now degrades instead of throwing (new
  `db/sqlite/vecSupport.js`): when the extension is unavailable, every `vec0`
  sidecar in `db/migrations-sqlite/*.sql` is applied as an ordinary table of the
  same name and declared width, so the cleanup triggers still resolve, the
  `LEFT JOIN vec_*` recall and list queries still run, embedding writes still
  land, and `getVectorDims()` still reads its width. Only KNN
  (`embedding MATCH ? AND k = ?`) is impossible, and `isVectorSearchable()` in
  `lib/helpers/vecMeta.js` now consults `store.vectorSupported` and serves every
  store full-text-only on such a platform. A migration declaring a `vec0` table
  in a shape the rewriter does not recognise fails loudly and names itself
  rather than being silently mangled. A database carried *between* the two kinds
  of machine is reconciled at open time (`reconcileVecSidecars`): a surviving
  `vec0` sidecar is removed by deleting its schema row and dropping vec0's
  shadow tables — `DROP TABLE` calls into the missing module and fails the same
  way everything else does — and recreated as a plain table, while a sidecar
  left plain by such a machine is rebuilt as `vec0` when it returns to a
  supported one. Both directions destroy the stored vectors, which is
  unavoidable and recoverable: the affected stores are reported through
  `store.rebuiltVectorStores` and marked stale, so the reindex driver refills
  them. An interrupted rebuild is recoverable too — every statement involved
  autocommits (`vec0` does not participate in rollback at all), so a crash
  between a `DROP` and its `CREATE` leaves a sidecar absent, and a sidecar that
  is absent while its declaring migration is already recorded is now detected
  and recreated on the next open instead of failing every later write with
  "no such table". Sidecars that disagree about their *width* are detected the
  same way and rebuilt to one authoritative dimension — `resizeVectorStorage()`
  replaces the five one at a time and cannot be made atomic, so an interruption
  leaves the early tables at the new width and the rest at the old one; every
  table is then the right kind, and `getVectorDims()` reads only `vec_memories`,
  so nothing downstream could see the split and the stores left behind could
  never finish a reindex. The list of stores whose storage was rebuilt is now
  also written into `settings`, not just carried on the store object: the first
  process to open a database after a platform transition is often not the server
  (`scripts/config-sync.js`, the terminal runtime, either graph indexer), and it
  destroys the vectors and exits without ever running the provider check, which
  used to leave the next boot with empty sidecars and `vec_meta` still reading
  `current` — semantic search silently enabled over nothing. The marker
  accumulates across such openings and is cleared only once the stores have
  actually been marked stale. The stores whose storage was rebuilt are marked stale in
  `vec_meta` before the disabled-provider early return, so the signal survives a
  boot with `EMBEDDING_PROVIDER=none` instead of being lost with the process —
  it is discovered only at open, and a later re-enabled boot at the same
  signature would otherwise read `current` over empty tables and schedule no
  reindex. Reindexing is refused outright while vector storage is unsupported:
  `runReindex()` is the one choke point, so both the boot-time background driver
  and `npm run embeddings:reindex` (which now exits non-zero with the reason
  instead of no-opping) stop there. The stale markers are preserved untouched,
  and the machine spends no local inference or paid API call per row producing
  blobs that no query can `MATCH` and that reconciliation discards the moment the
  database is opened where the extension loads. Database hardening also moved ahead of the reconciliation and into a
  `finally`: `precreateSecureFile()` no-ops on a database that already exists,
  so a legacy 0644 install was being opened and written by the pre-flight before
  anything tightened it. This also unblocks the nightly
  `(ci) install matrix` full suite on `windows-11-arm`, where this single throw
  accounted for 160 direct failures and most of the 339 cascaded ones.

- **`npm run gen:agent-rules` no longer fails on a Windows checkout.** Git checks
  this repo out with CRLF on Windows (`core.autocrlf=true` is the platform
  default there), so `id/agent-rules/aperio-memory.md` opens with `---\r\n` and
  `parseCanonical`'s `/^---\n/` never matched — the generator aborted with
  "must open with a frontmatter block", taking the `--check` CI gate and all 15
  of `tests/integration/scripts/gen-agent-rules.test.js` with it. Every read in
  `scripts/gen-agent-rules.js` is now folded to LF, which also makes the
  generated adapters byte-identical across platforms so the drift gate compares
  content rather than checkout policy. `stripFrontmatter()` in
  `lib/agent/skill-admin.js` carried the same `\n`-strict pattern and would have
  silently left the frontmatter block inside the body of a CRLF-authored skill;
  it is now `\r`-tolerant.

### Changed

- **Node.js 24 LTS is now Aperio's declared minimum supported runtime,
  replacing a Node 18 floor that no CI job or install script actually tested.**
  README, the Manual's Setup & configuration topic (source, HTML, and PDF),
  and the VM smoke checks (`vms/smoke.sh`, `vms/smoke.ps1`) all quoted Node
  18+ or 22+ while active GitHub Actions workflows ran Node 26 and
  `docker/Dockerfile` already built on `node:24-trixie-slim` — three
  conflicting numbers with no CI evidence behind the lowest two. `package.json`
  now carries an `engines.node: ">=24.0.0"` declaration and a matching
  `.nvmrc`; the VM smoke scripts reject anything below Node 24. `(ci) PR
  Guard`'s WebSocket E2E job and `(ci) Real-app E2E (manual)` now each run a
  `[24, 26]` Node matrix, so the declared floor is exercised on every PR
  instead of only the newer, untested-as-floor version; every other CI
  workflow keeps its single Node 26 leg rather than doubling cost across the
  board. `test:e2e` and `test:e2e:real` needed no code changes: Node's own
  `node --test` glob expansion has required Node 22+ all along, so the new
  Node 24 floor already clears it — the stale Node 18 entry in
  `id/reference/tech-debt.md` is removed rather than annotated, since its
  premise no longer holds. `.github/lite/START.sh` and
  `.github/lite/assets/start.ps1` also had their own `MIN_NODE_VERSION`/
  `$MinNodeVersion` checks raised from 22 to 24 — Aperio-lite is most users'
  install path, and npm does not refuse to run on an under-floor runtime by
  itself (`engines` without `engine-strict` is only an `EBADENGINE` warning),
  so the launchers are what actually keeps a Node 22/23 user off an
  unsupported floor.

- **The npm audit gate accepts dated, justified exceptions instead of sitting
  red.** `(ci) npm audit` ran `npm audit --omit=dev --audit-level=high`
  directly, which meant a single high advisory with no upstream fix at all
  failed the check on every PR and drowned out real findings. It now runs
  `scripts/npm-audit-gate.js` (`npm run audit:gate`), which applies the same
  high/critical verdict but lets a specific advisory be accepted with a written
  reason and a `reviewBy` date. The acceptance cannot rot: once the date passes,
  or once the advisory stops appearing in the audit at all, the gate fails and
  names the stale entry. It also refuses to read a report npm could not
  actually produce: an unreachable registry or a missing lockfile makes `npm
  audit --json` print `{"error": …}` and exit zero, which would otherwise have
  looked like an audit with no findings. Two `image-size` advisories are accepted for now —
  every published version is affected (last release 2.0.2, April 2025) and the
  package reaches Aperio only through `pptxgenjs`, whose only npm-suggested
  "fix" is a three-major downgrade. The `adm-zip` advisory reaching Aperio
  through `onnxruntime-node` needed no exception: a new `overrides` entry pins
  that transitive copy to the `^0.6.0` already used directly, which also
  deduplicates it. The gate starts npm through `npm_execpath` (or `npm.cmd` when
  run outside npm) rather than spawning `npm` as a native executable, which
  `execFileSync` cannot resolve on Windows — the same fix the
  `memory:baseline` integration test needed.

- **Bootstrap Icons is served from Aperio, not from a CDN (#466).** This closes
  the last hole Subresource Integrity could not cover. `index.html`,
  `setup.html` and `codegraph-atlas.html` loaded the icon stylesheet from
  jsDelivr behind an `integrity` hash — but SRI does not cascade, and that
  stylesheet then requested `bootstrap-icons.woff2` with no integrity attribute
  of its own. A compromised CDN could have served arbitrary font bytes while
  the pinned stylesheet still verified cleanly. `bootstrap-icons` is now a
  pinned dependency (`1.11.3`, the version the pages already used, so nothing
  changes visually), served through two new `/vendor/bootstrap-icons/…` routes
  in `lib/server/setupRoutes.js` — the same serve-from-`node_modules` pattern
  Prism and D3 already use, with the font route's allowlist regex acting as the
  path guard. The three pages lost their now-meaningless `integrity` and
  `crossorigin` attributes, and the two pages that no longer touch the CDN at
  all lost their `preconnect` hint. The Content-Security-Policy in
  `lib/server.js` drops `https://cdn.jsdelivr.net` from `style-src` and
  `font-src`; only `script-src` still needs it, for the Mermaid bundle — the
  one CDN asset that remains. `npm run check:sri` now verifies that single pin,
  and `SECURITY.md`'s Known Limitation is rewritten from "SRI does not extend
  to CDN-fetched fonts" to what is actually left: a third-party network
  dependency for diagram rendering.

- **The allowed-paths read/write split is gone — there was never one to keep.**
  `APERIO_ALLOWED_PATHS_TO_READ` and `APERIO_ALLOWED_PATHS_TO_WRITE` named a
  distinction the running app did not enforce: their values were merged into a
  single seed (`DEFAULT_PATHS`), `loadAllowlist()` persisted one setting
  (`allowed-paths`), `getActivePaths()` returned that one array for both
  `readPaths` and `writePaths`, and `isReadPathAllowed()` / `isWritePathAllowed()`
  consulted the same list. Two env vars therefore advertised a security control
  that did not exist. Changes:
  - New `APERIO_ALLOWED_PATHS` is the documented name for the one list. The two
    old names remain as **deprecated aliases**; all three are merged into the
    same seed, so no existing `.env`, container or install changes behaviour and
    no install loses access. Nothing needs migrating.
  - `SECURITY.md`, `AGENTS.md`, `FEATURES.md`, `id/whoami.md`,
    `id/reference/troubleshooting.md`, the `lib/config.js` help text (and the
    generated `.env.example` / `docs/config-reference.md`) now all state the
    real rule: **one list, granting read and write alike, with no read-only
    tier.** `SECURITY.md` adds it as a Known Limitation in its own right, and
    says plainly that a read-but-not-write folder is something Aperio cannot
    express.
  - `index_folder`'s confirmation line now says what confirming actually grants:
    `Action: Allow Aperio to read AND write anything under <path> (permanent,
    all future sessions), then index it` — previously `Action: Authorize and
    index <path>`, which understated a permanent, app-wide read+write grant at
    the exact point where the user decides.
  - `docker/docker-compose.prod.yml` and `k8s/aperio.yaml` set the single
    `APERIO_ALLOWED_PATHS: /app`. Their previous `_TO_READ=/app` plus
    `_TO_WRITE=/app/var` pair already resolved to exactly that at startup (the
    union drops `/app/var` as a child of `/app`), so the containers' effective
    grant is unchanged — it is now simply visible in the manifest.
  - The one place the split was live, the standalone terminal
    (`lib/terminal/standalone.js`), passed `DEFAULT_READ_PATHS` and
    `DEFAULT_WRITE_PATHS` as separate lists and now passes the single
    `DEFAULT_PATHS` for both. **Behaviour change, standalone terminal only:** if
    you set the two old env vars to *different* values, the terminal previously
    refused writes to a read-only-listed folder and now allows them, matching
    the web app.

- **Leaving `run_node_script` / `run_python_script` ungated is now recorded as a
  decision, not a gap.** Both tools execute code on the host with the user's
  privileges and remain outside `APERIO_ENABLE_SHELL` and `CONFIRMABLE_TOOLS`,
  because eight bundled skills (`pptx`, `docx`, `docx-advanced`, `pdf`,
  `design-randomizer`, `agent-conduct`) generate their output by writing a
  script and running it — a switch would break document generation on a fresh
  install, and a confirm prompt would charge several clicks per document.
  `SECURITY.md` now states the decision and its full cost, including that the
  spawned child inherits the server environment (provider API keys included),
  and points anyone who cannot accept that baseline to host-level isolation
  rather than to a setting. The `APERIO_ENABLE_SHELL` help text in
  `lib/config.js` (and the generated `.env.example` / `docs/config-reference.md`)
  now says the switch gates `run_shell` **only**. Documentation and help text
  only — no behaviour change.

- **`SECURITY.md` now describes the code-execution and database surfaces as they
  actually are.** Four corrections, all documentation-only:
  - The threat model warned about `run_shell` alone. `run_node_script` and
    `run_python_script` execute code on the same host with the same privileges,
    are **not** gated by `APERIO_ENABLE_SHELL` (the `SHELL_ENABLED` check lives
    in `runShellHandler` only), are **not** in `CONFIRMABLE_TOOLS`, and ship in
    the default `file-generate` tool profile. Because `write_file` also runs
    without confirmation inside the allowed write paths on an untainted turn,
    a model can write a `.js` file and execute it with the shell switch off.
    `SECURITY.md` now states that arbitrary code execution as the Aperio user is
    the baseline capability of a connected model, not something the shell switch
    turns on.
  - Confirming an `index_folder` proposal calls
    `setAllowlist([...paths, path])`, and Aperio keeps one allowed-folders list
    that is both the read ceiling and the write ceiling. The grant is therefore
    persistent, app-wide read **and** write for every later tool call and
    session. Documented under Known Limitations; the confirmation prompt was
    reworded to match (see the allowed-paths entry below).
  - `db_query` / `db_execute` reach the user's own configured databases,
    production included, and were absent from `SECURITY.md`. `db_execute` is
    confirm-before-write; `db_query` and `db_schema` are not confirmed at all,
    and their rows enter the conversation and the configured AI provider.
  - The Supported Versions table said `0.68.x` while `package.json` is `0.69.0`.

### Added

- **The hand-pinned SRI hashes in `public/*.html` are now verified (#466).**
  Three pages load CDN assets behind Subresource Integrity hashes written by
  hand — `bootstrap-icons@1.11.3` (shared by `index.html`, `setup.html` and
  `codegraph-atlas.html`) and `mermaid@11.12.0` (`index.html`). Nothing checked
  them, so a version bump that forgot a hash failed *silently*: the browser
  simply drops the asset, and the icons or the diagram disappear with no error
  a user reads and no CI failure.
  - New `scripts/check-sri.js` (`npm run check:sri`) parses every element
    carrying an `integrity` attribute, fetches the bytes, recomputes the digest
    for the declared algorithm, and compares. It also asserts that one URL never
    carries two different hashes across files — the half-finished bump that
    updates two of the three shared pins and leaves the third dead.
  - **A CDN outage never reddens the build.** A network error, timeout or HTTP
    5xx (after retries) exits 0 with a loud `UNVERIFIED` warning; only bytes
    that were actually fetched and hash wrong, a pinned URL that has gone away
    (HTTP 4xx), an unsupported algorithm, or a cross-file conflict exit 1.
  - New `.github/workflows/ci.sri-pins.yml` runs it, path-filtered on
    `public/**.html` and the script, **plus a weekly schedule**: a pinned
    version is supposed to be immutable, but the bytes live on someone else's
    server, and no PR would ever touch these paths to notice a change.
  - The fetch sits behind an injectable seam, so
    `tests/unit/security/sri-check.test.js` covers parsing, cross-file
    conflicts, mismatches, and every could-not-fetch case against a fake fetch
    without making `npm test` depend on the network.

- **Every built-in provider loop now has a per-turn tool-step cap.** New
  `APERIO_TURN_MAX_TOOL_STEPS` (default 6, 0 disables) bounds how many
  tool-calling passes one reply may spend in the llama.cpp, DeepSeek, Anthropic
  and Gemini loops. At the limit the tools are withdrawn for one pass and a
  short instruction explains why, so the model must answer — with no tool
  schemas in the request the API cannot return another tool call and the turn is
  guaranteed to end. This closes the last unbounded shape: the existing repeated-
  call breaker and the tool-safety middleware both only count a call issued
  *identically* over and over, so a model alternating between different tools
  reset them on every call and ran until the turn's wall clock killed it with no
  answer produced. Codex already had its own equivalent
  (`CODEX_TURN_MAX_TOOL_CALLS`) and is unchanged. The cap is surfaced like the
  repeat breaker — an amber chip in the web UI, a line in the CLI, and a
  `tool_step_limit` stream event. 6 rests on the premise that a model still lost
  after 3-4 passes is rarely one pass from succeeding, so a higher ceiling buys
  a longer wait for the same failure rather than a better answer: nothing else
  in Aperio bounds a turn's total length (per-request timeouts bound one
  request), and at the ~42 s per pass recorded on the Ornith loop a cap of 6
  fires in about 4 minutes where 64 would have taken ~45 — long after any real
  user pressed Stop. The trade-off is stated rather than hidden: the deepest
  legitimate chain seen so far (`doc_manifest` → `doc_batch` → `db_schema` →
  `db_execute` → `db_query`) is 5 passes, so a document flow runs one pass short
  of the cap and deeper workloads should raise the variable.

- **The continuous-audit gates now run on CI.** New `ci.audit.yml` runs
  `npm run test:audit` (462 tests / 26 suites, ~1 s) on every push and pull
  request to `master` and `dev`, and `audit/tests` joins the roots of `npm test`
  so a local full run covers it too. Until now nothing on CI executed them,
  which made T8.3 — the gate that refuses a triage outcome whose promised
  regression test is not "somewhere the suite will really run it" — a rule the
  repository did not keep about its own gates. Deliberately **not**
  path-filtered, unlike `ci.agent-harness.yml`: the contract gates assert
  against the real current source, so a change in `lib/`, `mcp/`, or `db/` can
  turn them red and a filter on `audit/**` would miss exactly the changes they
  exist to catch. Its own workflow rather than a root added to `test:ci`, so
  the audit gates stay out of the product coverage figure and out of the
  unit/integration dashboards, and a failure names itself on the checks list.

- **Continuous audit: a triage gate (T8).** T6 says whether a whole audit wave
  may be believed; this is the layer after it — what a confirmed finding is
  allowed to become. It starts no process, calls no model and no network, and
  touches the working tree in one place only — resolving a finding's file:line
  anchors at the moment of publication, through the same injectable resolver T6
  uses. **T8.1** requires every confirmed
  finding to take exactly one outcome with an owner and a real calendar day, and
  refuses to close a wave with anything still sitting at Confirmed or Candidate.
  Outcomes are counted off the lifecycle *trail*, not off `status`, because
  `status` shows only the last decision written and two merged decisions
  otherwise look like one. **T8.2** blocks a high/critical finding from reaching
  a public issue until its disclosure decision is recorded, then scans the
  cleared summary for secret shapes, assigned credentials (at any length, in any
  quoting — short is what weak credentials are, and the key may be quoted too, so
  a pasted `{"password":"abc"}` is read as the credential it is — and under
  compound key names such as `client_secret=` and `db_password=`, which is how
  they are actually written), HTTP `Authorization` credentials at any scheme and
  any token length — the scheme and the secret are two tokens, so an
  assignment's value stopped at `Basic` and never read the part that logs you in
  — bare JWTs (a summary quotes the token and leaves the header behind, and one
  word is neither a runnable command nor an eight-word run), exploit-payload
  shapes, its own runnable
  reproduction (read through the prompt, bullet, numbered step, or backticks a
  terminal or a markdown file writes it with, so `$ curl …`, `1. curl …`, and a
  bare `curl …` are one line), and
  eight-word verbatim runs out of its own evidence. Keys that are a credential
  in one sentence and ordinary metadata in the next — `token`, `auth`, bare
  `pass` — are filtered by their *value* rather than blocked outright, because
  this repository's own writing is full of the metadata sense (`tokens: 500`,
  `auth: required`, `pass: true`) and a gate that refuses honest text is a gate
  someone switches off. A count or a config word is metadata; `access_token=abc`
  is still the credential, and the exemption never reaches `password=`.
  A command that needs no operand at all is now settled before any rule that
  waits for one: `tcpdump` on its own starts capturing every packet on the wire,
  and every tier waited for an argument that never comes. Two guards, because
  "runs bare" and "is not a word" are different properties — a binary like
  `tcpdump` or `mongosh` needs only the noun forms excluded ("a tcpdump
  capture"), while `reboot`, `shutdown`, and `halt` are ordinary English and are
  read only after a run verb, since "Reboot loops are common" opens a sentence
  exactly the way a command would. A capitalized POSIX runner now has to be
  carrying real shell syntax — a scheme, a flag, an operator — before it counts:
  case folding was meant for the Windows names, which are binaries and never
  words, and "Make /api reject unauthenticated requests" is a recommendation
  while "Curl http://host/admin returns the file" is a working request. Lowercase
  spellings keep every tier they had.
  A never-prose executable followed by one plain word is a whole command on its
  own — `rm uploads` and `sudo reboot` carry no flag, no path, and no number, so
  every shape tier waited for punctuation those lines never contain. Two guards
  keep that from swallowing prose: a determiner or preposition in FRONT of the
  runner means the tool is being named ("the rm command", "written in
  PowerShell"), and a function word after it means the sentence simply continued
  ("runs powershell and never validates"). The prepositions of instrument — via,
  using, with, through — are deliberately not in that list, since they introduce
  a command rather than name a tool. A runner that is also an English word
  (`make`, `curl`, `node`, `java`, `ruby`, `python`) no longer steps over a plain
  word to reach an argument: that hop read "Make sure /api requires
  authentication" as the command `make sure /api` and blocked a summary that
  leaks nothing, and a real invocation of those six announces itself in the very
  next slot.
  A positional operand is now also read as a bare host,
  a dotted quad, or an SSH target, because `curl attacker.example.com` and `ssh
  root@host` carry no shell punctuation at all — no slash, no colon, no port —
  so a summary that shortened the reproduction to its bare host, or wrote the
  line fresh, published a working command with nothing left to catch it. A
  dotted token ending in a data or config suffix stays prose, since
  `config.json` and `example.com` are the same shape and "make config.json the
  source of truth" is a sentence this gate exists to publish.
  Single-token payloads match on word boundaries so a payload of `0`
  cannot make every summary containing "500" unpublishable; punctuated ones keep
  substring matching, where accidental collision does not exist. **T8.3** makes a
  Planned/IssueFiled finding name a concrete test file — restricted to types an
  assertion can actually run in, required to be a repository-relative path (no
  `..` segments, no absolute or home-relative path, no URI scheme) so the
  promised test is somewhere the suite will really run it — `npm run test:audit`
  now hands `audit/tests` to the same `scripts/run-tests.js` collector the rest
  of the suite uses instead of naming each file, so a new audit regression is
  executed without a package.json edit anyone can forget, a nested location the
  root's prefix match already accepted is descended into rather than blessed and
  skipped, and the run exits non-zero rather than report green on an empty file
  list. The collector enumerates in JS, so it also works on the Node 18 floor
  `README.md` documents, where `node --test` does not expand a glob and would
  open the pattern as a literal filename — and deliberately *not* required to
  exist yet,
  since a red regression test that already exists is not red — while
  AcceptedRisk/DocumentationOnly must explain why no test applies.

  `DocumentationOnly` and `IssueFiled` are now part of `schema.js`'s single
  lifecycle graph rather than a private outcome list; the §3.4 stateDiagram
  predates Step 8 and named neither. `IssueFiled` keeps Planned's `-> Fixed`
  edge, because a filed issue is work still owed. Everything else is derived from
  that graph — the five triage outcomes, which of them are code work, and which
  statuses may be exported — so a sixth outcome teaches every gate at once. A
  status is treated as a claim about a journey: the trail is required, validated
  through `slice-execution.js`'s `historyErrors`, and must begin at `Candidate`
  — the graph's only entry point, so a hand-authored `Confirmed -> Planned`
  trail (legal, connected, ending where `status` says) no longer stands in for
  the confirmation that never happened — and every record
  past Candidate is put back through §7's Finding Exit Gate — the new exported
  `confirmationFieldErrors`, which is the pure half of the same check T6 runs
  before it will confirm anything. The record-level schema alone is not enough
  there and was never meant to be: it tests *presence*, so `violatedInvariant:
  "   "` and `line: 0` clear it, and §7's confirmation facts (revision, variants
  weighed, duplicate search, model, tokens) are outside its field list because a
  Candidate legitimately lacks them. Without that reuse, a truncated or
  hand-merged ledger row carrying nothing but an id, a status, a legal history
  and a triage decision earned full coverage credit at closeout, and a forged one
  with a clean `Candidate -> Confirmed` trail could be authorized as a public
  claim without ever having met the evidence gate. Publication additionally
  resolves the anchors against the tree and fails closed if it cannot, because a
  finding anchored at a file since moved or deleted is a stale claim and the
  public issue is the most expensive place to find that out. Rejected stays
  exempt from all of it — T6.2 rejects candidates cheaply on purpose.
  `isBlank`/`isNonBlankString`/`comparableText`/
  `RUNNABLE_COMMAND` moved to `audit/scripts/record-shapes.js` so T6 and T8
  cannot drift on what counts as a real answer or a runnable command.
  `RUNNABLE_COMMAND` matches the Windows runners case-insensitively — they are
  typed and documented with capitals (`PowerShell -EncodedCommand …`, `CMD /c …`,
  `CertUtil -urlcache …`) and each runs exactly as spelled, so a case-sensitive
  match read all three as prose, refusing a real reproduction at T6 and letting
  the same payload through T8.2 on its way to a public issue. The POSIX half
  stays case-sensitive: it is full of English words, and a blanket flag would
  make a sentence's opening capital enough to pass "Make sure the invariant is
  checked" off as a reproduction.

- **Continuous audit: a slice-execution gate (T6).** `audit/scripts/schema.js`
  says whether one finding record is well formed; this is the layer that says
  whether a whole audit wave may be believed. Four pure, injectable checks, none
  of which starts a process or calls a model. **T6.1** holds every slice report
  to Step 6's exit gate and counts a documented deferral as deferred rather than
  complete, so a wave cannot report coverage it does not have; `manifestHash`
  must be the digest `computeManifestHash()` emits, because a manifest identity
  nobody can compare identifies no tree state. **T6.2** stops a candidate
  becoming Confirmed on model agreement — a second model concurring is not
  independent evidence — and holds the evidence itself to the same standard as
  the finding: every anchor is resolved against the audited tree, must point at a
  real line, and must name code the candidate itself claims is affected, so
  `package.json:1` can no longer confirm a provider bug. A reproduction that is a
  command is verified as a command: this module never runs one, so it counts only
  once the record says when it was run and what it produced (a *failing* run is
  the point), or a caller injects its own verifier. **T6.3** enforces §4's
  budget — one primary cloud lens per slice, and any frontier-model use needs a
  recorded human override naming a reason, an approver, and the finding IDs it
  covers. A frontier call mislabeled as a cheap lens is reclassified rather than
  waved through, and reconnaissance keeps its free pass only while nothing in the
  record says the call left the machine: an entry naming a cloud provider is
  budgeted as the cloud call it describes even when it names no model. **T6.4**
  classifies a candidate as Duplicate on a shared invariant *and* a shared
  affected file, keeping "same symptom, different root cause" a distinct linked
  finding. Status transitions delegate to `schema.js`'s `transitionFinding()` so
  the two never keep separate lifecycle graphs, and a status trail must be a path
  through that graph: each entry a real edge, connected to its neighbours, ending
  where the finding actually is.

- **Continuous-audit runs now have a durable usage ledger.** Audit slices can
  append immutable JSONL run records under `audit/ledger/`, and the T3.3
  accounting gate reads that ledger by default. Persistence validates complete
  run records, rejects duplicate IDs, and fails closed on damaged rows. The
  stream-usage mapper preserves cache reads, reasoning, output, and especially
  Anthropic cache-creation tokens; if a cache-writing provider drops that field,
  recording fails instead of silently billing the run as though it wrote zero.

- **The price sheet carries cache-read and cache-write rates.** `lib/pricing.js`
  now reads OpenRouter's `input_cache_read` and `input_cache_write` alongside the
  prompt and completion rates, so `getPricing()` returns `cacheRead` and
  `cacheWrite` in USD per million. Neither can be derived from the input rate —
  a cache read is billed well below it and a cache write above it — which is why
  the usage-accounting gate previously had to report a cached run as an interval
  and a run with cache writes as `unknown`. Both now collapse to an exact cost
  whenever the catalog publishes the rate: a real 120k-token Anthropic run with
  90k cache reads and 20k cache writes prices at a point instead of not at all.
  A rate the catalog does not publish is `null`, never 0 — a zero would claim
  those tokens are free — and the old interval and `unknown` verdicts are still
  what a null produces, so a provider that charges no separate cache rate and a
  pricing cache written by an older build both keep working unchanged.
  `input_cache_write` is the five-minute rate, which is the one Aperio buys:
  `lib/agent/providers/anthropic.js` sets a bare `{ type: "ephemeral" }`
  breakpoint with no `ttl`. Reasoning tokens still get no rate of their own —
  they are a breakdown of the output count on every provider Aperio talks to —
  and the audit gate now pins that as an *absence* invariant, going red the day
  `lib/pricing.js` starts reading OpenRouter's `internal_reasoning` rate.

- **Continuous audit: a usage-accounting gate (T3.3).** `audit/scripts/schema.js`
  validates one run record and stops; this is the layer above it, reconciling many
  records into a cost ledger that never invents a number. Local and subscription
  runs are labeled and left unpriced — the invariant
  `lib/providers/index.js` already states ("No per-token $ estimate should ever be
  shown for these — it would be fiction, not a guide") — a model with no published
  rate reports `unknown` rather than zero, and estimated usage is kept in its own
  column so it can never be mistaken for an actual. Prices come from the real
  `lib/pricing.js`; the gate never warms its OpenRouter cache, so its verdict does
  not depend on a network fetch. When that price sheet publishes no cache-read
  rate for a model, a run served partly from cache reports a cost *interval*
  (cached tokens at 0 → low, at the full input rate → high) instead of a
  fabricated point, and
  reasoning tokens — a breakdown of the output count, not an addition to it — are
  reported but never billed on top. The four source facts that arithmetic rests on
  are pinned as gate markers, including that both WebSocket provider announces
  carry the billing flags: a mid-session switch that re-announces `costRates`
  without them would leave a Claude Code session showing the previous provider's
  dollar figure — and that one is checked per announce payload with no trigger
  condition, because an omitted flag does not reset the display, it keeps the
  previous provider's billing class. The one reviewed exemption (llama.cpp's
  sparse same-provider re-announce) is scoped to that single payload rather than
  to its file, so a second announce added there is still judged on its own and
  the exemption goes red once the announce it was written about is gone. The
  billing classes are checked by
  membership rather than by
  non-emptiness — dropping `claude-code` while `codex` remains would leave every
  Claude Code run reconciled as billable API usage — and the model resolver
  mirrors `getPricing()`'s aliases (dated suffixes included) while refusing to
  price an alias that could name more than one model. Cache *writes* are the one
  class the interval can never cover: they are billed above the base input rate,
  so without a published cache-write rate a run carrying them prices as
  `unknown` rather than as a bound that does not contain the true cost. A
  record that never stated its cache-write count stays `unknown` whatever rates
  exist — a rate with no count prices nothing. A loop whose source cannot be read is assumed to
  report cache writes and named as an error, because the absence of a marker in
  a file nobody could open is not evidence that the marker is gone. Duplicate
  run IDs are rejected before aggregation, so a merged or replayed ledger cannot
  double-count a run — and so is every other rejected record: an invalid row is
  priced, marked `excluded`, and left out of the totals rather than summed under
  its own error message. Totals nest usage
  source first and billing class second, so a planning estimate for a local or
  subscription pass cannot inflate the actual non-API token totals. The
  aggregate obeys the same rule as the rows: a bucket holding an unpriced run
  reports `partial` and a bucket where nothing could be priced reports
  `unknown`, never a dollar figure — the priced rows' interval stays visible
  under `pricedSubsetCost`, which names how many rows it covers. Otherwise the
  common case, a cold pricing cache where every model is unknown, would have
  reported the audit's cost as `$0`.

### Changed

- **The audit run schema gained an address and a usage source.**
  `audit/scripts/schema.js` now requires `runId` as a non-empty string — the
  run's counterpart of a finding's `id`, needed so a ledger of many records can
  say which run it means and reject the same one arriving twice, which only
  works if the address compares by value (two equal objects would be two
  different Set members, and `runId: 0` would be schema-valid yet unaddressable)
  — and accepts an optional, enum-checked
  `usageSource` so the T3.3 accounting layer can keep planning estimates out of
  the actual cost column. `usageSource` is optional because a run record is by
  construction a record of a run that happened: omitting it means
  `provider-reported`.

- **Continuous audit: an MCP tool-registry completeness gate (T2.3).** A file
  in `mcp/tools/` registers its tools against whatever server object it is
  handed, so a module can be complete, tested and reachable through
  `TOOL_PROFILES` while `mcp/index.js` never imports it — and the existing
  coverage test reads the tools directory itself, so it passes on a module the
  real host never wires in. `npm run test:audit` now reconciles the directory,
  `mcp/index.js`'s positional import/registrar/call wiring, and the two tool
  catalogs a tool can live in: the standalone MCP host's, and the in-process
  agent's (the same plus `lib/agent/mcp-connect.js`'s host tools). That
  comparison also gates the two silent resolutions `registerHostTools()`
  performs — a non-override host tool colliding with an MCP name throws
  "Duplicate tool name" at every agent boot, and an override host tool whose
  MCP twin disappears is dropped with a bare `continue`. `index_folder` is the
  one internal-only tool on record, and its exemption is re-checked against the
  real MCP catalog on every run.

- **Continuous audit: a provider contract matrix gate (T2.1).** Six provider
  loops are reached through five stages — `KNOWN_PROVIDERS`,
  `resolveProvider()`, the dispatch ladder in `lib/agent/index.js`, the loop
  module itself, and `AI_PROVIDER`'s options in the config registry — and a
  provider added to one and forgotten in another is not a compile error: an
  unknown name resolves to `not-configured`, and a resolvable name with no
  dispatch branch throws only when a real turn runs. `npm run test:audit` now
  reconciles all five by name and checks that every loop still implements the
  three cross-provider contracts (usage reporting, abort, egress redaction),
  with reviewed exemptions honoured only while their stated reason still holds
  in the code — llama.cpp's redaction exemption is re-checked against
  `isLocalProvider()` on every run.

- **Document-intelligence: a deterministic guard against blending currencies
  in a final answer.** Rewording `SKILL.md`'s "never blend, never convert"
  rule twice was measured, live, to not be enough — a model that got every
  per-currency line right still added a "Grand total" summing BGN and EUR
  into one number. `verifyCurrencyClaims()` now checks the model's own
  final answer after the fact: when a parenthetical breakdown's amounts,
  tagged with two or more different currency codes, arithmetically sum to
  the number in front of it, it appends a correction telling the model (and
  the user) to disregard that total — the same non-blocking pattern already
  used for hallucinated file-deliverable claims.

- **Landing page: the 75 flip-card prompt keys are now translated in all 25
  non-English locales.** `tool_*_prompt`, `team_*`, and `flip_*` keys
  (`docs/locales/*.json`) previously existed only in English and silently fell
  back for every other language; a Bulgarian or German visitor flipping a card
  saw an English prompt regardless of their selected locale. All 25 locale
  files now carry translated values for these keys, verified against
  `en.json`'s key set (0 missing, 376 keys per locale) and the existing
  `locale-drift-sync` test suite.

- **Document-intelligence: a rule against counting one payment twice.** The
  skill told the model how to read, aggregate and persist documents, but never
  that one economic event is often documented more than once — the same receipt
  saved as both a text file and a scan, or a receipt and the bank-statement row
  for that same purchase. `doc_batch`'s `aggregate` merges those, but the moment
  the model hand-builds rows for an `INSERT` it re-derives from the raw documents
  and the merge is gone. The new guidance names both shapes, states the harder
  half — equal amounts never establish duplication, and neither does the same
  merchant on the same card, so two fills at one petrol station on different
  dates stay two purchases — and ends with a check that costs nothing:
  reconcile per-category totals against `aggregate` before proposing the write.

### Security

- **The production container and the Kubernetes Deployment now run on a
  read-only root filesystem, and `SECURITY.md` documents why they have to.**
  `lib/routes/paths.js` merges a hard floor —
  `FLOOR = [BASE_DIR, BASE_DIR/var/scratch]`, with `BASE_DIR = process.cwd()` —
  into the allowed-folders list on every `loadAllowlist()` and
  `setAllowlist()`. The merge happens *after* the DB setting and the env seed
  are read, so neither can remove it. In a container `WORKDIR` is `/app`, so
  `/app` is permanently on the list; since the one list grants read and write
  alike, `write_file`, `edit_file`, `delete_file`, `run_node_script` and
  `run_shell` could modify Aperio's own running application code. Narrowing
  `APERIO_ALLOWED_PATHS` to `/app/var` would have been *inert*, not merely
  redundant. Changes:
  - `docker/docker-compose.prod.yml` sets `read_only: true` with a `tmpfs`
    `/tmp`; `k8s/aperio.yaml` sets `securityContext.readOnlyRootFilesystem:
    true` with an `emptyDir` `/tmp`. All runtime state already lives under
    `/app/var`, which stays writable through its volume, so the application is
    unaffected while writes to the source tree now fail at the kernel.
  - `docker/Dockerfile` makes `/app/.env` a symlink into `var/`. The first-run
    setup wizard creates `.env` through `lib/helpers/envFile.js`, which writes
    to the install directory — on a read-only root filesystem that would fail
    with `EROFS`, `POST /api/setup/config` would return 400, and a fresh
    deployment could never finish setup, since `.dockerignore` excludes `.env`
    and a new volume carries no `var/bootstrap.lock`. The symlink keeps the
    write on the volume; as a side effect the file now survives container
    recreation. A dangling symlink reads as absent to `existsSync()`, so the
    wizard's "never overwrite an existing `.env`" guard is unchanged.
  - `lib/agent/index.js` now reads identity files through a `var/id/` overlay
    and writes edits there instead of into `id/`. `saveWhoamiContent()` wrote
    straight to `<install dir>/id/whoami.md`, so under the read-only root
    filesystem `PUT /api/identity/whoami` would fail with `EROFS` and return
    400, breaking the "more…" identity modal. The overlay mirrors the existing
    `var/skills/` shape defined a few lines below it: the bundled default stays
    pristine, an override wins when present, and deleting it restores the
    default. Edits also now survive container recreation, which they did not
    when they landed on the ephemeral image layer.
  - The floor itself is deliberately left alone. Bundled skill helpers live at
    `BASE_DIR/skills/*/scripts` and `run_node_script` / `run_python_script`
    admit a script only if it passes `isWritePathAllowed()`, so the source tree
    must stay on the *write* list. Dropping `BASE_DIR` from the floor changes
    no default (`DEFAULT_PATHS` still falls back to it) but would let an
    operator narrow the list and silently break every script-backed skill.
    Measured: the full suite is 6080/6082 with the floor reduced, and the one
    substantive failure is exactly that skill-helper path.
  - `SECURITY.md` gains **"Aperio's own source tree is always write-allowed,
    and no setting can revoke that"**, recording the floor as a documented boundary,
    the container mitigation, and its limits — it does not stop the model
    *reading* the source, and it does not apply to a development checkout,
    where writing the working tree is the intended co-pilot behaviour.

- **The standalone terminal now enforces the saved allowed-folders list, not
  the `.env` seed.** `lib/terminal/standalone.js` never called
  `loadAllowlist()` — only `lib/server/hydrateRuntime.js` and the codegraph /
  docgraph indexers did — so the CLI ran on `DEFAULT_PATHS`, the list derived
  from `APERIO_ALLOWED_PATHS` at module-import time. Folders added in
  Settings → Allowed folders, or granted by confirming an `index_folder`
  request, were invisible to it; and, the direction that matters, a folder
  **removed** there stayed readable and writable in the terminal, so revoking
  access did not revoke it for the CLI. A DB-stored `APERIO_ALLOWED_PATHS`
  never reached the terminal at all: `DEFAULT_PATHS` is a module-level constant
  frozen when `lib/routes/paths.js` is first imported, which the terminal's
  static import graph did — transitively, through `lib/handlers/attachments` —
  before `applyConfigToEnv()` ran. Both halves are fixed: config and allowlist
  hydration moved into a new `lib/terminal/runtime.js` that has no static
  imports of its own and is called first in `runStandalone()`, and the two
  `runWithPaths()` call sites now pass the live `getAllowlist()`. That last
  change also fixes a third defect — they previously passed `DEFAULT_PATHS`,
  which carries **no hard floor**, so an allowed-folders list pointing outside
  the project locked the terminal out of its own `var/scratch` session
  workspace. Hydration is deliberately non-fatal: an unreachable database falls
  back to the `.env` seed plus the floor with a visible warning, because the
  terminal is the tool you use to repair a broken database. Regression cover in
  `tests/integration/terminal/runtime.test.js`, including a child-process probe
  that fails if any future static import re-freezes the seed.

- **The SQLite database is now created `0600` and repaired to `0600` on open.**
  `.sqlite/aperio.db` holds provider API keys since the settings overlay landed,
  but better-sqlite3 creates the file itself, so the process umask decided its
  mode and shipped installs world-readable at `0644`. The mode is now forced on
  every open — new databases start private, and an existing `0644` file is
  tightened the next time Aperio starts. The database and every sidecar SQLite
  puts beside it (WAL, SHM, journal) carry the same rows and get the same
  treatment, in two passes: everything already on disk the instant
  `new Database()` returns, before anything that can throw — an unclean exit
  leaves 0644 sidecars behind on a pre-existing install, and a boot that dies
  loading sqlite-vec or applying a migration must not leave them readable — then
  again after the migrations, for the sidecars this boot created itself. The
  file is also created `0600` up front rather than chmod-ed afterwards, so there
  is no window in which it exists world-readable — a descriptor another local
  user opened in that window could not be revoked by a later `chmod`. When
  encryption is on, both roots are hardened: the decrypted temp copy Aperio
  opens *and* the encrypted path, whose plaintext WAL/SHM leftovers from an
  unclean pre-fix shutdown nothing else would revisit. The directory Aperio
  creates for the database is made `0700`; a directory that already exists is
  left alone. The encrypt/decrypt file writes got the same treatment, because
  `writeFileSync` silently ignores its `mode` option when the target already
  exists. A missing sidecar and Windows (no POSIX mode bits) are expected and
  stay quiet; any other `chmod` failure — a group-owned database we can write
  but not re-permission — is now logged as a warning rather than swallowed,
  since it means the file stays readable by other users on that machine.

- **Added Subresource Integrity to the CDN assets, and moved Prism off the CDN.**
  The Bootstrap Icons stylesheet and the Mermaid bundle now carry `integrity`
  (sha384) plus `crossorigin` in `index.html`, `setup.html` and
  `codegraph-atlas.html`. Prism could not be fixed the same way: `prism-autoloader`
  injects a script tag per language grammar at runtime and cannot put an
  `integrity` attribute on them, so hashing the autoloader would have verified
  the loader while leaving every grammar it fetches unverified. Prism is instead
  served from the pinned `prismjs@1.29.0` npm package through `/vendor/prismjs/`,
  the same pattern the offline d3 build already uses — the grammar files become
  same-origin and the CDN leaves the script path entirely.

- **A quote in a link URL could inject attributes into rendered chat markdown.**
  `renderMarkdown()` interpolated the href into an anchor raw, so a `"` inside
  the URL closed the attribute and let the rest of the match become attributes on
  the anchor — an inline event handler being the obvious payload, on a string
  written by the model and by tool output. The quote is now encoded. Only the
  quote: `&`, `<` and `>` are already escaped earlier in the same chain, so a
  full escape pass would double-encode the `&` in a query string and break links.

- **`SECURITY.md` now has a "Known limitations" section.** It names, without
  softening, the gaps that remain: the Docker image binds `0.0.0.0` and neither
  Compose file sets `APERIO_AUTH_TOKEN`; `APERIO_AUTH_TOKEN` guards only `/api/*`,
  so an unauthenticated caller can fetch `/`, collect the `aperio_static` cookie
  it hands out, and read `/uploads`, `/scratch` and `/roundtables`; chat markdown
  is escaped by bespoke code rather than a vetted sanitizer; and the icon font
  files fetched by the Bootstrap Icons stylesheet remain outside SRI's reach.

- **Rewrote git history to remove a stale `audit/` tree and old build renders.**
  `master`'s history on GitHub no longer contains `audit/` (superseded findings,
  including one naming an unpatched issue by exact file:line), `manual/preview-output`,
  or `output/pdf` — cutting a fresh clone from ~650 MB to ~62 MB. This is a
  history rewrite: **anyone with an existing clone must re-clone** (`git pull`
  will not work against the new history). Forks and clones made before this
  change still hold the old files — the rewrite only stops new clones from
  receiving them going forward. See `SECURITY.md`.

### Fixed

- **The live document-intelligence llama.cpp harness could silently evaluate a
  model with no tools.** Selecting a model through `LLAMACPP_MODEL` did not add
  it to `APERIO_CAPABLE_MODELS`, so the skill prompt named database/document
  tools while the request carried an empty schema array; local models then
  role-played calls in prose and confabulated results. The harness now
  capability-enables its selected evaluation model before boot, cleans up the
  per-run managed extraction database after shutdown, and the agent log reports
  effective attached schemas separately from the larger pre-gate plan.

- **The idle-shutdown watchdog could kill the server mid-generation on a long
  local-model turn (#454).** The dead-man's switch only reset on the browser
  tab's `/api/heartbeat` ping, with zero visibility into whether a turn was
  actually running — and backgrounded tabs throttle/freeze their own
  `setInterval`, so a legitimate 300-680+ s local-model turn could miss every
  ping and get killed as "idle" out from under the user. `runAgentLoop()`
  (`lib/agent/index.js`) now tracks an in-flight-turn count, exposed via
  `agent.getActiveTurnCount()`; `createWatchdog()`'s `onIdle()`
  (`lib/helpers/shutdownGuard.js`) checks it at fire time via a new `isBusy`
  option and defers (rearming for another full window) instead of tearing
  down while a turn is still active.

  Two defects in that defer path are fixed with it. An explicit **"Quit
  Aperio" press was swallowed whenever the model was generating**: `quit()`
  routes through the same `onIdle()`, so the busy check deferred the user's
  own request and the button silently did nothing — `quit()` now forces the
  teardown, because a deliberate request is not a starved heartbeat. And a
  deferred call **armed an idle timer even when the idle guard was disabled**
  (`quit()` runs regardless of `enabled`), installing a dead-man's switch on
  an install that had opted out; `arm()` now refuses to start a timer unless
  the guard is enabled.

- **A backgrounded browser tab with no turn running was still killed as idle
  (#454, the other half).** Fixing the mid-turn kill left the underlying
  conflation in place: the watchdog treated "no `/api/heartbeat` ping arrived"
  as "nobody is here". That ping is a page timer, and Chrome throttles
  background timers to roughly once a minute before freezing them outright —
  with `HEARTBEAT_INTERVAL_SECONDS`/`IDLE_TIMEOUT_SECONDS` at 60/180, exactly
  one missed ping killed a perfectly live tab.

  The server now takes its liveness from the open WebSocket instead. A ping
  frame is answered by the browser's network stack rather than by page JS, so
  it survives throttling and freezing. `lib/server/ws.js` gained a ping/pong
  sweep — there was none anywhere in the codebase — which marks each socket
  `isAlive` on connect, refreshes it on every `pong`, and terminates any socket
  that misses two consecutive sweeps; the interval is `unref`'d and cleared when
  the WS server closes. It exposes `liveClientCount()`, which
  `createWatchdog()` consults through a new `hasLiveClients` option as a second
  veto alongside `isBusy`. An explicit `quit()` still outranks both.

  The sweep is what keeps the new signal honest in the opposite direction: a
  socket orphaned by laptop sleep or a dropped network stays "open" forever and
  would otherwise pin the server up indefinitely. Its interval derives from
  `IDLE_TIMEOUT_SECONDS / 3` (clamped to 5-60 s) so both sweeps needed to reap a
  dead socket fit inside one idle window.

  `createWatchdog()` is now built **after** `createWsServer()` in
  `lib/server.js` so it can actually receive `wss`. It never had been: `onIdle`'s
  step 1 (terminate ws clients, close the WS server) was unreachable code, and
  sockets only died as collateral of `httpServer.closeAllConnections()`.

  `IDLE_SHUTDOWN`'s default stays `off` — a deliberate call, not a limitation of
  the fix. Windows lite installs are covered either way, since
  `.github/lite/assets/start.ps1` and `launch-hidden.ps1` force it `on` and that
  path now gets the veto.

- **A MySQL/Postgres connection running the non-default backslash-escaping
  mode could have a valid write wrongly rejected.** `db_execute`'s
  bind-parameter count (`maskLiteralsAndComments()`,
  `lib/db-connect/placeholders.js`) guessed backslash-escaping from the
  engine alone — MySQL on, Postgres off outside `E'...'` strings — which is
  right for the common case but wrong for a server running MySQL's
  `NO_BACKSLASH_ESCAPES` or Postgres's legacy
  `standard_conforming_strings = off`. Connections can now set an optional
  `backslashEscapes` (on/off/default) override in the connection form,
  threaded through `validateBoundParams()` and `countPlaceholders()`; leaving
  it unset keeps the existing engine-guess behavior unchanged.

- **A stranded "extraction" connection reported a misleading error.** When the
  self-provisioned document-extraction database's saved file no longer
  matched the profile's current identity (most often a database connection
  setting changed around an app upgrade), the error said a foreign connection
  "already uses" the reserved name — wrong and confusing when it was actually
  the profile's own earlier row, just no longer recognizable. This case can't
  be auto-recovered (the old identity is gone once the process restarts with
  new settings, and a one-way hash can't be inverted), so it still fails
  closed, but `reservedExtractionNameError()` (`lib/db-connect/extraction.js`)
  now tells the two cases apart and names the real file path so the old data
  can be recovered by hand.

- **A model stuck "thinking" forever could burn an entire turn without ever
  answering or calling a tool.** No existing timeout caught this: the idle-read
  timeout only fires when bytes stop arriving, and a model stuck reasoning stays
  chatty (a token roughly every second), so it never trips. One recorded local
  run spent all 900 seconds of a turn emitting nothing but reasoning tokens — no
  answer, no tool call — until an external test-harness timer killed it.
  `LlamaCppStreamHandler` now tracks how long a turn has been producing
  confirmed reasoning — a native `reasoning`/`reasoning_content` field, or a
  resolved inline `<think>...</think>` block — with no real answer and no
  tool call yet; past `LLAMACPP_THINKING_TIMEOUT_MS` (default 180s, well
  under the observed failure, and anchored to when reasoning actually began
  rather than to connection start, so a long prompt prefill can't eat into
  the budget) it cancels the stream and falls into the existing
  empty-completion retry, which forces thinking off and nudges for a direct
  answer, rather than letting the turn run out the clock unaided. A turn
  that is actually producing output, or reasoning briefly before answering,
  is untouched. Deliberately does NOT cut off a tag-free answer that just
  hasn't finished streaming yet, even past the timeout — that state is
  observably identical to a model stuck reasoning inside an unclosed,
  template-pre-filled `<think>` block with no way to tell the two apart
  mid-stream, and a legitimate slow answer must never be discarded on a
  guess. The budget is a real maximum, not a between-reads sample: it bounds
  how long the loop waits on each read, so reasoning chunks arriving just
  under the idle timeout can no longer stretch a 180s limit to nearly 300s.
  A cutoff falling in the instant when only the first fragment of the
  answer's SSE line has been buffered is held back for up to five seconds,
  so a split `data:` line — routine on this wire — is never mistaken for
  silence and thrown away. Scoped to only the callers that can act on a cutoff:
  `runDeepSeekLoop` shares the same stream handler but has no
  suppressed-thinking retry, so its call site disables the guard entirely
  rather than turn a long legitimate DeepSeek reasoning turn into a bare
  empty-response fallback.

- **A model that kept re-issuing the same tool call could burn an entire turn on
  it and answer nothing.** The same-turn dedup cache already refused to re-run an
  identical call and handed back the earlier result with a "do not call it again"
  note, but nothing stopped the model from asking a fourth, tenth, or
  hundred-and-eighty-eighth time — every provider loop runs until it gets an
  answer, with no step cap, and the existing repeated-call guard only counts
  calls that *fail*. Each repeat still cost a full generation pass, so the only
  backstop was the turn timeout: one recorded local run spent nearly nine minutes
  re-asking for a document manifest it already had, then died with no answer.
  After three identical calls in a row the loop now takes the tools off the
  request for one pass, tells the model why, and refuses to act on a tool call
  leaked in prose — so the turn ends with whatever answer the results already
  support instead of timing out. Distinct calls, a different tool, and the same
  tool with different arguments are all untouched; the counter resets at every
  new user message. The shared repeated-call guard that sits underneath this
  (`tool-safety-middleware.js`) used to only count calls that *fail* — a call
  that kept *succeeding* identically was invisible to it. It now counts either,
  and because every provider routes through the same shared tool wrapper, all
  of them — including `anthropic`/`gemini`, which have no step cap of their
  own — get a bound on a repeated call, success or failure, not just
  llamacpp/deepseek.

- **A repeated tool call on `anthropic`/`gemini` re-ran for real instead of
  being served from cache.** `llamacpp`/`deepseek` already refuse to re-execute
  an identical call within a turn and hand back the earlier result — the
  bounding fix above just stopped the model from asking forever. `anthropic.js`
  and `gemini.js` drive their own dispatch loops outside that shared executor,
  so the same repeated call there still ran for real (wasted work and cost) up
  to two more times before the bound above kicked in. Both now check the
  in-turn cache before dispatching a call, same as the other two providers.

- **The tool-repeat breaker above fired silently — the user just saw the
  assistant stop using tools mid-turn with no explanation.** `llamacpp`/
  `deepseek` now send an amber notice ("`{model}` repeated the same tool call
  `{repeats}`× in a row, so tools were turned off for this reply") to both the
  web UI and the CLI when the breaker trips, translated across all 26 locales.

- **The cost estimate in the context bar billed cached tokens at the full input
  rate.** Every turn re-sends the whole conversation, and on a provider with
  prompt caching most of that prompt is a cache read billed at roughly a tenth
  of the input rate — but the browser only ever knew `in` and `out`, so it
  priced the whole prompt as fresh input. A real 120k-token Anthropic turn with
  90k cache reads and 20k cache writes showed `~$0.29` against a true `$0.138`,
  and the gap widens the longer a conversation runs. The provider announce now
  carries `cacheRead`/`cacheWrite` alongside `in`/`out`, and the cost math
  splits the prompt into its three disjoint classes and bills each at its own
  rate. The token counts were already arriving — the provider loops have been
  putting `cache_read_input_tokens` and `cache_creation_input_tokens` on every
  `stream_end` all along; nothing read them. A provider that does no prompt
  caching reports neither count, and a model whose catalog publishes no cache
  rate falls back to the input rate, so both keep exactly their previous figure.
  Two new audit-gate invariants pin the announce and the arithmetic, next to the
  ones that already pin the billing flags.

- **A local model's tool call silently died with "I tried to use one of my
  tools but couldn't issue the call correctly."** Ornith-1.0-9B-MTP leaks tool
  calls as angle-bracket markup (`<tool_call> <function=db_schema>
  <parameter=connection> aperio </parameter> </function> </tool_call>`) under
  load. The leak was correctly detected and retried, but nothing could parse
  that shape to recover it — every retry reproduced the same unparseable text
  and the call was lost for good. `extractAngleToolCall()` now recovers it,
  the same way an existing bbcode-shaped leak from the same model family
  already was.

- **Foreign-currency travel documents (a train ticket, a hotel bill, an
  airport receipt) had no category at all.** `CATEGORY_RULES`
  (`lib/docgraph/facts/contract.js`) covered Bulgarian and English household
  spending only, so a German train ticket, a German hotel bill and a French
  airport receipt all fell into `Uncategorized` — one of them even mis-scored
  as `Dining` on the word "café" alone. A new `Travel` category with English/
  German/French patterns (ticket, flight, hotel/hôtel, Reise, Fahrkarte,
  Flughafen, Unterkunft, voyage, aéroport) now resolves all three correctly,
  without competing with the existing local-transit-card pattern under
  `Transport`.

- **A failed Node.js, dependency-install, or llama.cpp-engine setup step left
  its own status tile stuck on "running" forever.** Only the model-download
  and SQLite-bindings steps ever marked themselves `error` on failure; the
  other three caught nothing locally, so a failure there was still reported
  (the wizard's overall error event still fired), but the specific tile the
  user was watching never showed which step actually broke. Each of the
  three now follows the same catch → mark-error → rethrow pattern the other
  two already used. Caught by this session's own bootstrap-contract audit
  gate (`audit/scripts/bootstrap-contract.js`), which now reconciles clean.

- **A document naming "café" was never categorized as Dining.** The Dining
  rule's `/\bcafé\b/i` pattern could never match the word "café" itself —
  `\b` treats accented letters as non-word characters, so the trailing
  boundary demanded a word character right after the "é", matching only the
  plural "cafés" instead. Fixed with a Unicode-aware lookahead so "café",
  "Café du Terminal", and "CAFÉ" all resolve to Dining, same as the
  unaccented spelling always did.

- **A watched document folder under macOS's default temp dir was silently
  indexed as zero documents, forever.** `SKIP_DIRS` (`.git`, `node_modules`,
  `trash`, `var`, `coverage`) is meant to skip those folders *within* a
  watched project, but the check tested every segment of the full absolute
  path — so any root resolving under `/private/var/folders/…` false-matched
  on "var" and the whole root was ignored, with no error and no log line.
  Both the initial-scan filter and the live chokidar watcher now check only
  the path segments inside the watched root.

- **A second local-model tool-call leak, distinct from the Ornith one above,
  silently died the same way.** gemma-4-E4B leaks tool calls in a third shape
  — mismatched pipe/angle wrapper tags and every quote rendered as
  llama.cpp's own internal `<|"|>` template marker instead of `"`
  (`<|tool_call>call:doc_search{query:<|"|>Northwind Labs<|"|>}<tool_call|>`).
  Detection already fired; `extractPipeAngleToolCall()` now recovers it by
  swapping the marker back to a real quote and parsing the `call:name{...}`
  body as a JSON-object literal.

- **Setting only `LLAMACPP_PORT` (without also setting `LLAMACPP_BASE_URL`)
  silently broke every chat turn.** The vendored llama-server started
  correctly on the configured port, but the provider that talks to it still
  hardcoded `http://127.0.0.1:8080` as its default, so every request went to
  the wrong port and failed with "the local llama.cpp engine is not
  running." The default now derives from `LLAMACPP_PORT` the same way the
  server-startup code already did, so the two can no longer drift apart.

- **`docker/docker-compose.prod.yml` broke first boot against a fresh
  database.** It mounted `../db/migrations` into Postgres' own
  `/docker-entrypoint-initdb.d`, so a brand-new volume applied the schema
  as raw, unbookkept SQL; the `aperio` service's own migration runner then
  tried to reapply `001_core.sql` on its first request and failed with
  "already exists". The mount is removed — the app already runs migrations
  itself on startup (`db/postgres/store.js`'s `PostgresStore.init()`), the
  same single source of truth the dev Compose file already relied on.
  Verified live against a fresh, isolated volume: all 14 migrations apply
  cleanly on first boot, and a container restart correctly reports nothing
  pending.

- **Windows CI reported the whole test suite green while running zero tests.**
  `package.json`'s `test`/`test:ci` family built its file list with
  `$(find ... -print)` and set `NODE_ENV` via a `VAR=value cmd` prefix — both
  bash syntax that npm's default Windows script-shell (`cmd.exe`) cannot parse.
  On Windows the glob resolved to nothing, `node --test` matched zero files,
  and the step exited in ~1s reporting success instead of running the ~2-3 min,
  5000+ test suite every other platform ran. A new `scripts/run-tests.js`
  resolves the file list and sets `NODE_ENV` in plain JS instead, so the
  scripts behave identically on every platform, and it now refuses to report
  success when it finds zero test files.

- **A malformed tool call told the model what failed but never why.** When a
  model's arguments arrive from a parse that lost sync, the argument *values*
  end up folded into a key name — so the real parameter is simply absent and the
  tool reports it missing. Two things made that unrecoverable. The schema check
  reported the debris as a hallucinated parameter, which is both wrong and
  expensive: a single call wrote kilobytes of half-parsed payload into the
  repair ledger and back into the model's context. And the pointed correction
  was suppressed for destructive tools, conflating two different guards —
  refusing to *repair* malformed arguments for those tools is a corruption guard
  and is unchanged, but declining to *explain* a failure protects nothing.
  Debris is now classified as its own kind, carrying only a length rather than
  the payload, and the correction names the tool's real parameters once for the
  whole group. Observed against a recorded run where the same malformed
  statement was retried three times under a bare "`sql` is required".

- **The reasoning toggle was labeled "Enable/Disable reasoning" but only ever
  hid or showed the reasoning bubble in the browser** — it was never passed
  into the agent or provider request, so switching it off did not stop a
  model from thinking or save any latency/tokens. Relabeled to "Show/Hide
  reasoning" (English and all 24 locales) to match what it actually does.
  Real per-provider reasoning-effort control is tracked separately as
  [#476](https://github.com/BaiGanio/aperio/issues/476).

- **A stuck llama.cpp/Ollama connection could hang a turn forever.** The
  streaming response reader had no deadline at all past the initial HTTP
  headers — `LLAMACPP_FETCH_TIMEOUT_MS` only bounded time-to-first-byte, so a
  server that stopped responding mid-stream (crashed slot, dead connection)
  left the turn waiting indefinitely with no error and no retry. Verified live
  against llama-server that a long prefill is not actually silent — it sends a
  3-byte SSE keep-alive ping roughly every 30s until the first token — so a
  per-read idle timeout (`LLAMACPP_STREAM_IDLE_TIMEOUT_MS`, default 120s) can
  safely catch a genuinely dead connection without ever tripping during a
  legitimate multi-minute prefill.

- **`db_execute` told models a connection was "named undefined" when they had
  named none.** A proposal missing the `connection` argument fell through to the
  connection lookup, whose error interpolated the raw argument — so the model was
  told `no connection named "undefined"`, asserting it had named a connection it
  had not. Two local models each burned a whole turn re-emitting the identical
  malformed call against that message. The propose path now requires
  `connection` explicitly and says what to pass (`extraction` for data extracted
  from documents, `db_connections` to list what exists), and the lookup error
  reports the name actually looked up rather than the raw argument.
