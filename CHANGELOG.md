# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions follow [Semantic Versioning](https://semver.org/).

Older versions: [2026 and earlier](docs/changelog/2026.md)

---

## Unreleased

## [1.2.6] — 2027-01-01

### Fixed
- with `DB_BACKEND=postgres`, Aperio waits up to 30 seconds for Postgres, and then stops with a clear error. Before, it used an empty SQLite database, and new memories went to the wrong place (#725)
- a shutdown stops only the llama-server that Aperio started or took over. Before, it could stop another program on port 8080 (#725)
- terminal: `/restart --hard` keeps all saved Settings, and reads `.env` again. Before, a value that Aperio changed while it ran could delete the saved one (#725)
- terminal: a failed start shows the reason. Before, it could end with no message (#725)
- a start that fails no longer leaves a dead server. During the first setup, the page shows the reason and you can try again. Later, Aperio stops with an error (#725)
- an engine that does not get ready in 30 seconds is stopped. Before, it kept running (#725)
- a shutdown always closes the database, also when another step fails, and ends after about 10 seconds (#725)
- errors during a shutdown or a restart no longer count as a crash, so a restart does not end with Aperio off (#725)
- the choices of the setup page stay saved when the database is not new (#725)
- aperio.live: a commit that is pushed during a deploy is built too, and a change only in `skills/` or `id/` is deployed (#725)
- release: packaging an old version no longer gives that old version to new installs (#725)
- a local Docker build no longer copies private files, such as the memory database, into the image (#725)
- macOS and Linux: the uninstaller stops only the Aperio server. Before, it could also close your browser (#725)
- Settings no longer shows a saved value as active when Aperio ignores it because it is not valid (#725)
- Settings never shows a database password: `DATABASE_URL`, `DB_CONNECTIONS` and the saved database connections are masked (#725)
- Settings saves only the settings of Aperio and your own names from `.env`. Names of the system are refused (#725)
- the GitHub token and the webhook secret follow the same rule as all settings: the newest change wins, and `APERIO_CONFIG_PRECEDENCE=env` locks them. Saved values are kept, and a new one works without a restart (#725)

## [1.2.5] — 2027-01-01

### Fixed
- with `APERIO_DB_ENCRYPT` on, the server and its tool process share one open copy of the database. Before, the tool process deleted the copy of the server, and new data was lost (#724)
- with `APERIO_DB_ENCRYPT` on, a save that fails or stops in the middle no longer destroys the good database (#724)
- with `APERIO_DB_ENCRYPT` on, Aperio never makes a new key while an encrypted database exists. On Linux and Windows, a failed key lookup stops the start with a clear message. Before, it replaced the key, and the database could not be opened again (#724)
- Linux: the key file `~/.aperio/db.key` still works after you install `libsecret-tools` (#724)
- the first start with `APERIO_DB_ENCRYPT` keeps the newest data of the old database (#724)
- a merge of duplicate memories keeps all text, and never mixes memories with a different type or privacy level (#724)
- export and import keep the status of a wiki article, so a draft stays a draft (#724)
- a folder that you remove in Settings stays removed. Before, an indexed code folder got access again at the next start (#724)
- after you remove a folder, Aperio stops watching and indexing it at once, and the code and document tools no longer show its content. The index stays hidden until you add the folder back or delete it in the panel (#724)
- recall finds the nearest live memories on SQLite. Before, old versions of edited memories could push them out, and `remember` could save a duplicate (#724)
- round-table: a provider error, such as a timeout, ends the discussion with an error. Before, the error text was used as the answer of a model (#724)
- background jobs: a run is in the history from its start. A stop of Aperio or of the jobs ends the running job and saves it as "interrupted" (#724)
- background jobs: a failed step or a failed model call is saved as an error, and the next steps do not run. Before, it was saved as "ok" (#724)
- background jobs: a job with an interval of more than 24 days keeps its interval. Before, it ran again and again without a pause (#724)
- background jobs: a restart or an edit of a job no longer runs all interval jobs. The next time is counted from the last run (#724)
- an edit of only the tags or the importance keeps a memory in the semantic search, and every edit keeps the pin (#724)
- the `local-only` tag makes a memory private in `propose_memory` and `update_memory` too, not only in `remember`. A tagged proposal is not sent to the cloud embedding service (#724)
- Postgres: a proposed or imported memory with a short language name such as `en` can be saved (#724)
- a retry of a failed embedding uses the newest text. Before, it could write the search data of an old text (#724)
- Postgres: an edit of a memory marks its wiki articles as stale, as SQLite does (#724)
- Postgres: one bad source file no longer stops the code index of the whole folder (#724)
- a folder that you delete in the Code Graph or Document Graph panel during its first index stays deleted. Before, it came back (#724)
- Settings shows the real number of days that chats are kept: 90. It said 14, but Aperio always used 90. A wrong number, such as -5, now means 90 and no longer 1 (#724)
- SQLite: wiki search uses the `status` and `tags` filters, and hides archived articles, as Postgres does (#724)
- a wiki refresh no longer replaces an article that was edited in the meantime, and a refresh that is not saved is reported as failed (#724)
- the folder watchers use the same file rules as the first scan (#724)
- big or strange documents no longer slow down Aperio while it indexes them (#724)
- indexing skips a file that it cannot read, and continues with the next one. Reading a file has a time limit and a memory limit (#724)
- a file that could not be indexed is tried again at the next index. Before, it was marked as done (#724)
- Postgres: an import or a merge that fails changes nothing. Before, a part of it could stay (#724)
- a chat that you delete while it is open leaves no files behind. After a crash, the daily cleanup removes such files when they are older than `SESSION_RETENTION_DAYS` (#724)
- background jobs: when you delete a run, its saved tool results are deleted too (#724)
- background jobs: a job with a prompt keeps its files in the data folder of the server, also when `APERIO_RUNTIME_ROOT` is set. Before, the cleanup did not find them (#724)
- with `APERIO_SESSION_KEY` set, saved tool results are encrypted too, not only the chats. Results that were saved before stay as they are, and can still be read (#724)
- Postgres: a proposed wiki draft with an unknown source memory is saved, without that source. Before, Aperio said "saved" but it was not (#724)
- the search for duplicate memories no longer blocks other tools on SQLite, and the background check runs only when a memory changed (#724)
- background jobs: files that change while a watcher job runs are given to one more run after it. Before, they were lost (#724)
- GitHub triage: a closed issue leaves the list of issues to triage (#724)

## [1.2.4] — 2027-01-01

### Fixed
- Windows: the steps of a saved workflow show only the file name, not the full path (#528)
- a slow computer no longer gives up on a database file right after it removed an old lock (#528)

## [1.2.3] — 2027-01-01

### Fixed
- shell commands check a path inside an option, such as `grep --file=/folder/file`, and every path of `git diff`. Options that start another program or write a file are refused
- shell commands refuse a link to a file outside the allowed folders, and secret files such as `.env`. A search in a folder leaves secret files out

## [1.2.2] — 2027-01-01

### Fixed
- Windows: shell commands keep the `\` in a path, and such a path is checked against the allowed folders (#528)
- git in the shell no longer takes `computer:folder/repo` for a local folder (#528)

## [1.2.1] — 2027-01-01

### Fixed
- Windows: Aperio can read PDF files. Before, it stopped with "PDF could not be parsed" (#528)
- Windows: file tools cannot open Aperio's own database through the other name of a folder, and a new file is never made through a dead link outside the allowed folders (#528)

### Removed
- the keyword field of the skill editor, the keyword skill matcher and the `autotune` skill. The model picks skills from their descriptions since 0.74.0. Your own skills with a `keywords` line still load (#662)

## [1.2.0] — 2027-01-01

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
