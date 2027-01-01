# 🔒 Security Policy

We take security seriously. This document outlines which versions receive 
security updates and how to responsibly report vulnerabilities.

---

## 🛡️ Automated Security Coverage

This project uses **five layers** of automated security monitoring:

| Tool | What it does |
|------|-------------|
| 🤖 **Dependabot** | Automatically scans dependencies and opens PRs for vulnerable packages |
| 🔬 **CodeQL Advanced** | Static code analysis that detects vulnerabilities in the source code itself |
| 📈 **Codecov** | Tracks code coverage metrics and reports on test coverage; ensures your test suite covers critical code paths and prevents regressions |
| 📊 **SonarQube** | Looks for bugs, security problems and hard-to-read code on each push |
| 🎯 **Codacy** | Reviews style, complexity and duplicated code on each push |

---

## ✅ Supported Versions

Only the versions below actively receive security patches:

| Version | Supported | Notes |
|---------|-----------|-------|
| 1.0.x   | ✅ Yes    | Current stable — fully supported |
| < 1.0   | ❌ No     | No security patches. Upgrade to the latest release. |

> **Recommendation:** Always use the latest release for the most recent features and security fixes.

---

## 🧭 Scope & Threat Model

Aperio is **local-first**: by default the server binds to loopback (`127.0.0.1`)
and is meant to run on a machine you trust.

- **Scripts and the shell run in an OS sandbox (#690).** `run_node_script`,
  `run_python_script` and `run_shell` (allow-listed programs, no shell
  syntax; `mcp/tools/shell.js`) start programs as your user. With
  `APERIO_SANDBOX=auto` (the default) they run inside an OS sandbox on macOS
  and on Linux outside a container (`mcp/tools/shell/sandbox.js`, built on
  `@anthropic-ai/sandbox-runtime`: Seatbelt on macOS, bubblewrap on Linux).
  Inside it a program can read only the allowed folders, the session
  workspace, Aperio's `skills/` and `node_modules/`, system files and the
  Node/Python install folders. It cannot read the home folder, the rest of
  Aperio's `var/` data, the database (`.sqlite/` or the file in `SQLITE_PATH`)
  and its open copy in the temp folder, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`,
  `~/.docker`, or secret files such as `.env` and keys, even inside an
  allowed folder. It can write only in the allowed folders. On macOS it cannot
  create, replace, rename or delete a `.git` entry there, and cannot change the
  settings or hooks inside one, submodules and worktrees included. On Linux
  the settings and hooks of repos that exist are read-only too. A new `.git`
  entry cannot be blocked there, so Aperio checks after each run: it renames
  an entry that can start programs to `git-disarmed-…` and says so. That check
  looks 4 folder levels deep, in at most 5000 folders, and not in
  `node_modules` (`mcp/tools/shell/gitGuard.js`). On both systems a script
  can make a folder that git reads as a bare repo, with its
  own settings. So do not run git in a folder that a script made and you did
  not check. `git config --global safe.bareRepository explicit` makes git
  ignore such bare repos. Network goes only to
  the hosts in `APERIO_SANDBOX_ALLOWED_DOMAINS` (default `github.com`). The
  policy is rebuilt before each run, so a newly allowed folder works at once.
- **Every child gets a minimal environment** (`mcp/tools/shell/childEnv.js`):
  `PATH`, `HOME`, locale, temp-folder, CA-certificate and Windows system
  variables only. Provider API keys, tokens and other secrets in Aperio's
  environment never reach it. There is one exception: for a `git` command with
  a bare github.com URL, `run_shell` gives that one process `GITHUB_TOKEN` as
  a login header that git sends only to `https://github.com/`. The token is not
  in the command line or the URL, so git does not save it in `.git/config`. A
  git hook that runs in that command can still read it. This holds with or
  without the sandbox.
- **Asking at the edge.** On macOS, when the sandbox blocks a file outside the
  allowed folders, a card offers Allow once / Add folder / No; the run is
  repeated only after a click (`mcp/tools/shell/sandboxAsk.js`). Secret
  files, `.git`, Aperio's `var/` and home secret folders are never offered,
  and "Add folder" is never offered for the home folder, a top-level folder or
  a folder holding Aperio. When a sandboxed program connects to a host that is
  not allowed, it waits while a card offers Allow once / Always allow / No
  (`mcp/tools/shell/netAsk.js`); no answer in 2 minutes, or no browser to
  ask, counts as No. The answers travel over an authenticated side channel
  between the server and the tools process, so the model cannot answer for
  you.
- **Where there is no sandbox.** On Windows and in containers (where the
  container is the boundary), each script, and each command of a shell you
  turned on, shows a "Run this script?" card first (Run / No). The same
  happens on Linux without `bubblewrap`, `socat` and `ripgrep`; Settings → Extras shows the missing programs, and the lite
  installer offers to install them. `APERIO_SANDBOX=on` refuses to run
  anything when the sandbox cannot start. `APERIO_SANDBOX=off` turns off the
  sandbox and the asking: programs then run with your user's full rights.
- **The shell switch.** `APERIO_ENABLE_SHELL=auto` (the default) turns
  `run_shell` on where the sandbox is active, and in a container, where each
  command waits for your click. In a container an approved command can read
  Aperio's own data, as an approved script can. `on` turns it on
  everywhere, also without the sandbox. `off` turns it off.
  `run_node_script` and `run_python_script` are not behind this switch, by
  decision: eight bundled skills (`pptx`, `docx`, `docx-advanced`,
  `pdf`, `design-randomizer`, `agent-conduct`, …) build documents by
  writing a script and running it, and Aperio keeps that working for people
  who should not have to know what a shell switch is.
- **Fixed tools outside the sandbox.** LibreOffice runs only through
  `office_convert` (`mcp/tools/office.js`): three fixed jobs, checked input
  and output paths, no free flags, a fresh profile per run. `git init` and
  `git clone` run outside the sandbox with an allow-list of options, no hook
  templates and no user or system git config (`mcp/tools/shell/gitCreate.js`);
  every other git command runs inside it. `run_shell` refuses `git -c`,
  `--config`, `--exec-path`, `--upload-pack`, `--receive-pack` and
  `--exec`, which can run any program.
- **The `claude-code` provider** has every Agent SDK built-in tool turned off
  (`tools: []`), so it works only through Aperio's tools and their limits.
- **The model can create the script it then executes, with no confirmation.**
  `write_file` / `edit_file` / `append_file` run directly for any target inside
  the allowed write paths; the confirm flow (`mcp/tools/files/interrupt.js`)
  fires only when the turn has already read untrusted content (the `__tainted`
  path, INJECT-01). A clean turn can therefore write a `.js` file into the
  session workspace and run it without a confirm click. Where the sandbox is
  active, that code is held by the sandbox rules above; where it is not
  (`APERIO_SANDBOX=off`), treat arbitrary code execution as your user as the
  baseline capability of any model you connect. The boundary that matters is
  the allowed-folders list, the sandbox, and the trust you place in the model
  and in the content it reads.

- **The Codex provider is a coding agent, not a secret boundary.** Keep
  `CODEX_SANDBOX=workspace-write` (or `read-only`) and use it only in trusted
  workspaces. The sandbox constrains writes, but Codex and code it runs can read
  accessible project content and inherit credentials required by the provider
  process. Use `danger-full-access` only inside an externally isolated host.
- **The login (`APERIO_REQUIRE_AUTH=on`) closes the whole application.** With it,
  every page, file, API call and WebSocket needs an OIDC sign-in (Keycloak by default)
  and the role in `APERIO_OIDC_ROLE`, or the `APERIO_AUTH_TOKEN` of a machine client.
  For a login server without roles (Google), `APERIO_OIDC_ALLOWED_EMAILS` and
  `APERIO_OIDC_ALLOWED_DOMAINS` also let people in. They are an OR with the role.
  An email counts only when the ID token has `email_verified` set to `true`. Entra ID
  does not send it, and its email can be changed by the user, so use roles there. A
  domain counts only by Google's `hd` claim, never by the end of the email. Aperio does
  not start when a login setting is missing, a scope or an allow-list entry is not
  valid, or a URL is not `https://` (`http://` works only for `localhost`). It is
  off by default. It is an entry gate, not user
  separation: everyone who signs in shares one memory and one allowed-folders list,
  and gets the model's code-execution capability described above. Give the role, or a place
  on an allow-list, only
  to people you would give a shell on that machine.
- **Do not expose Aperio directly to untrusted networks.** For LAN/hosted use, turn
  on the login above, or set `APERIO_AUTH_TOKEN` (shared-secret gate), `APERIO_TLS_CERT`/`APERIO_TLS_KEY`
  (HTTPS), and optionally `APERIO_SESSION_KEY` (encrypts the chats and the saved tool results
  on disk; results saved before you set the key stay in plain text), or
  front the app with a reverse proxy that terminates TLS and authenticates.
- **Browser-side injection defense** — Helmet now emits a Content-Security-Policy
  by default (`APERIO_CSP=on`). Scripts are limited to Aperio itself and the
  explicitly used jsDelivr assets; network connections are limited to the app
  and WebSocket transports. `APERIO_CSP=report` is available for rollout
  diagnostics, while `APERIO_CSP=off` is a temporary troubleshooting escape hatch.
- **Secrets at rest** (`.env`, sessions, logs, handoffs) are written `0600`.
  The SQLite database is too — it carries provider API keys from the settings
  overlay alongside every memory. An older install created before this was
  enforced is repaired to `0600` the next time Aperio opens it.
- **The Settings API never returns a secret.** Keys, tokens, `DATABASE_URL` and the
  passwords of database connections are only shown as "set". It saves only registered
  settings and your own names from `.env`. It refuses names that belong to the system
  or to Aperio itself, and a saved value for such a name is not applied.
- **Git history was rewritten on 2026-08-15** to remove an old `audit/` tree
  (superseded findings, one of which named an unpatched bug with exact
  file:line locations) plus stale build renders (`manual/preview-output`,
  `output/pdf`) from `master`. New clones no longer receive these files. This
  does **not** retroactively remove them from forks or clones made before that
  date — if you cloned or forked `aperio` before 2026-08-15, treat any copy of
  that history as still containing the old files.
- **SQLite at-rest encryption** — when `APERIO_DB_ENCRYPT=1`, the SQLite database file is encrypted with AES-256-GCM. The decryption key is generated on first run and stored in the OS keychain (macOS Keychain, Linux libsecret, Windows DPAPI) — never on disk. The plaintext database only exists in a temporary location while the app is running; it is re-encrypted on shutdown. See [Database Encryption](#database-encryption) below.

### Database Encryption

When `APERIO_DB_ENCRYPT=1` is set, Aperio encrypts the SQLite database file at rest:

| Property | Detail |
|----------|--------|
| **Algorithm** | AES-256-GCM (authenticated encryption) |
| **Key length** | 256 bits (random, generated on first run) |
| **Key storage** | OS keychain / DPAPI (macOS Keychain, Linux libsecret, Windows DPAPI) |
| **Key on disk?** | Never — the key is retrieved from the keychain at startup and held in memory |
| **Plaintext on disk?** | Only in `$TMPDIR` while the app is running; encrypted back on shutdown |
| **Crash recovery** | If the app crashes, the next startup detects the leftover temp DB and restores any writes newer than the encrypted file |

**Platform coverage:**

- **macOS** — uses the `security` CLI to store the key in the login keychain. Zero configuration needed.
- **Linux** — uses `secret-tool` from `libsecret-tools` (`apt install libsecret-tools`). Falls back to `~/.aperio/db.key` with `0600` permissions if the package is not installed (a warning is logged).
- **Windows** — uses DPAPI via PowerShell. The key is encrypted with the current user + machine context and stored at `%APPDATA%\aperio\db.key`. Cannot be decrypted on another machine or by another user.

**Limitations:**

- The encrypted database cannot be opened directly with SQLite tools — it is opaque ciphertext on disk.
- Migrating to a new machine requires either: (a) exporting the keychain entry, or (b) starting fresh with a new database (move the encrypted database file to another folder, then restart). Aperio never makes a new key while an encrypted database exists.
- Journal mode switches from WAL to DELETE when encrypted (WAL files would leak plaintext to the temp directory).
- Only applies to the SQLite backend (`DB_BACKEND=sqlite` or auto-detected SQLite). Postgres uses its own encryption mechanisms (provider-managed for cloud, filesystem-level for Docker).

---

## ⚠️ Known Limitations

These are real, currently-unfixed properties of the shipping code. They are
listed so you can judge whether your deployment is affected — not as a roadmap,
and not with the sharp edges filed off.

- **The Docker image binds every interface, and neither Compose file turns on
  authentication.** `docker/Dockerfile` sets `HOST=0.0.0.0`, and
  `docker/docker-compose.prod.yml` publishes the app as `"${PORT:-31337}:31337"`
  — with no `127.0.0.1:` prefix, unlike the Postgres service directly above it.
  Neither file sets `APERIO_AUTH_TOKEN`. A default `docker compose up` therefore
  exposes an unauthenticated Aperio — memories, settings, conversations, and any
  tools you enabled — to everything that can route to the host. Before running
  the container on a network you do not fully control: set `APERIO_AUTH_TOKEN`,
  and bind the published port to `127.0.0.1` or to one specific interface.

- **`APERIO_AUTH_TOKEN` gates the API, not the application.** The guard returns
  early for every path outside `/api/`, so the app shell at `/` is served to any
  caller. That shell is also what hands out the per-process `aperio_static`
  cookie which gates `/uploads`, `/scratch` and `/roundtables`. An
  unauthenticated client can therefore request `/`, keep the cookie it is given,
  and read agent-generated and user-uploaded files out of the workspace without
  ever presenting the token. The shared secret is a gate on the data API and the
  WebSocket; it is not a perimeter. If you need one, put a reverse proxy that
  authenticates *every* path in front of Aperio.

- **Chat markdown is rendered with a hand-written escaper, not a vetted
  sanitizer.** Model output and tool output are turned into HTML and assigned
  through `innerHTML`. The escaping is deliberate and tested, but it is bespoke
  code on a hostile input path, and a bespoke escaper is a weaker guarantee than
  a maintained sanitizer. The browser Content-Security-Policy (`APERIO_CSP=on`,
  the default) is the second layer here — do not turn it off on an instance that
  renders untrusted content.

- **One allowed-folders list grants read *and* write, with one exception:
  Aperio's own folder.** Aperio keeps a single app-wide list
  (`settings['allowed-paths']`, `lib/routes/paths.js`). Any folder that a user
  puts on that list is readable and writable — `write_file`, `edit_file`,
  `delete_file` and `run_node_script` may all act anywhere under it.
  `APERIO_ALLOWED_PATHS` only *seeds* the list on first run; afterward the DB
  setting is authoritative and is edited in Settings → Allowed folders.
  `APERIO_ALLOWED_PATHS_TO_READ` and `APERIO_ALLOWED_PATHS_TO_WRITE` are
  deprecated aliases that seed the same single list. In the web app they never
  enforced a read/write split, in any version. Up to and including `0.69.0`
  the **standalone terminal** (`lib/terminal/standalone.js`) did pass the two
  seeds as separate read and write lists; it now uses the same single list as
  everything else. If you need a user folder the model can read but not write,
  Aperio cannot express that — do not add it.

- **The chat can change a few settings, and only after a click.** The tool
  `propose_setting` only makes a request. The user sees the old and the new value
  on a card, and the server saves the change after the click. A tool call cannot
  approve its own request (`mcp/tool-approvals.js`). The list of settings is short
  and fixed (`lib/settings-guide/chat-changes.js`): the provider, the models,
  language, text size, voice, the two thinking switches, the code and document
  graph, and auto recall. Secrets, login, allowed folders, sandbox, shell, network,
  privacy, encryption and every `.env`-only key are refused, and so is every new
  key until somebody adds it. `aperio_settings` says only "set" or "not set" for a
  secret. When the turn read a file, a web page, a document, an issue, a picture
  or the output of a script, and the user's own message does not name the setting,
  the card warns that the change can come from that text and names the source.
  **Limit:** with the Codex provider this warning does not show, because Codex runs
  its own tool process; the click is still needed. No tool can
  restart Aperio. A script that the user lets reach `localhost` could ask the
  server for it, so do not allow that host for a script you do not know.

- **Aperio's own folder is always readable and never writable by the model,
  except `var/scratch`.** `lib/routes/paths.js` keeps a hard floor —
  `BASE_DIR` (`process.cwd()`) and `BASE_DIR/var/scratch` — and merges it
  into the allowed-folders list on every read of the list, after the DB setting
  and the env seed. Removing the project root in Settings → Allowed folders, or
  narrowing `APERIO_ALLOWED_PATHS`, does not take it away. The model sees all
  of `BASE_DIR` from the first run (docgraph, codegraph, bundled skill
  scripts under `BASE_DIR/skills`). For writes, `BASE_DIR` is denied and only
  `BASE_DIR/var/scratch` is allowed. The deny wins even when a user adds a
  parent folder (for example `~/Projects`). The deny is checked on the real
  path, after links are resolved, so a link elsewhere cannot point a write into
  `BASE_DIR`. This limits only the model's file tools: a developer can still
  edit the code on the machine and restart.
  - **In a container this is the application directory.** `docker/Dockerfile`
    sets `WORKDIR /app`, so `BASE_DIR = /app`: readable by the model, not
    writable, except `/app/var/scratch`.
  - **A read-only root filesystem is still the second layer.**
    `docker/docker-compose.prod.yml` sets `read_only: true` with a `tmpfs`
    `/tmp`, and `k8s/aperio.yaml` sets
    `securityContext.readOnlyRootFilesystem: true` with an `emptyDir` `/tmp`.
    All runtime state lives under `/app/var`, which stays writable through its
    volume. `/app/.env` is a symlink into `var/` (`docker/Dockerfile`) so the
    first-run setup wizard can still create it, and identity edits from the
    "more…" modal go to the `var/id/` overlay (`lib/agent/index.js`), as skill
    edits go to `var/skills/`.
  - Not covered: `run_shell` and the script runners execute programs, and a
    program can write wherever the operating system lets it. The deny above is
    a rule of the file tools, not a sandbox.

- **The file tools open the file first, then prove the path.** `read_file`,
  `read_docx`, `scan_project` (key files), `write_file`, `append_file`,
  `edit_file` and the confirm-before-write digest read and write only through
  `gatedRead()` / `gatedWrite()` (`lib/routes/paths.js`). Each one opens the
  file, then checks that the real path of the open file (same device and inode)
  is inside an allowed folder, is not a secret file, and is a regular file. A
  link swapped in between the check and the use is refused (`E_SWAPPED`). A
  FIFO or device is refused (`E_NOT_FILE`) and never blocks the read. A null
  byte or a `\\?\` / `\\.\` device path is refused before any file
  call. The secret check runs on the requested name and on the real name, so
  `notes.txt` linked to `.env` is refused. Known gaps, still check-then-use:
  `delete_file`, `grep_files` and
  `lib/helpers/artifactActions.js`. `create_dirs` can still leave an empty
  folder outside the list if a parent is swapped during the create.

- **Fixed: the standalone terminal enforced the *env seed*, not the saved
  allowed-folders list.** Up to and including `0.69.0`,
  `lib/terminal/standalone.js` never called `loadAllowlist()` — only the server
  (`lib/server/hydrateRuntime.js`) and the two graph indexers did. The terminal
  therefore enforced `DEFAULT_PATHS`, the list derived from
  `APERIO_ALLOWED_PATHS` at module-import time, and two divergences followed.
  Folders added in Settings → Allowed folders, or granted by confirming an
  `index_folder` request, were invisible to it. And — the direction that
  matters for an assessment — a folder **removed** in Settings stayed fully
  readable and writable in the terminal, so revoking access there did not
  revoke it for the CLI. A DB-stored `APERIO_ALLOWED_PATHS` never reached the
  terminal at all: `DEFAULT_PATHS` was a module-level constant evaluated when
  `lib/routes/paths.js` is first imported, which happened before the terminal
  hydrated config from the DB. The terminal now hydrates the same list as
  everything else (`lib/terminal/runtime.js`, called first in
  `runStandalone()`), and the hydration is deliberately non-fatal: if the
  database is unreachable it falls back to the `.env` seed plus the hard floor
  with a visible warning, rather than locking you out of the tool you would use
  to repair the database. **If you are assessing an installation at `0.69.0` or
  earlier, audit `APERIO_ALLOWED_PATHS` in `.env` as well as the saved list —
  in the terminal, the env value is the one that was enforced.**

- **Fixed: the file tools enforced the *env seed*, not the saved
  allowed-folders list.** The file, image and shell tools run in a separate
  helper process (`mcp/index.js`). Up to and including `0.72.0`, that process
  never loaded the saved list. It used `APERIO_ALLOWED_PATHS` plus the hard
  floor. Folders added in Settings → Allowed folders were refused. A folder
  that was set in `APERIO_ALLOWED_PATHS` and then **removed** in Settings
  stayed readable and writable for these tools. The helper process now reads
  the saved list before each tool call (`mcp/allowed-folders.js`), so a change
  in Settings applies at once. If the list cannot be read, the tool call fails.
  If no list is saved yet, the env seed still applies. The same rule holds when
  another program (Codex, Claude Desktop, Cursor) starts `mcp/index.js`: a saved
  list now wins over `APERIO_ALLOWED_PATHS` in that program's settings. **If you
  are assessing an installation at `0.72.0` or earlier, audit
  `APERIO_ALLOWED_PATHS` as well as the saved list.**

- **Confirming an `index_folder` request grants that folder permanent,
  app-wide read *and* write access.** The confirm calls
  `setAllowlist([...paths, path])`
  (`lib/agent/host-tools/index-folder.js`), which appends to the single list
  described above. The grant is persisted, not scoped to the indexing job or
  the session: from the moment you click confirm, every tool in every later
  conversation may write anywhere under that folder, until you remove it in
  Settings → Allowed folders. The confirmation text says so in full — `Action:
  Allow Aperio to read AND write anything under <path> (permanent, all future
  sessions), then index it`. Confirm `index_folder` on a folder only if you
  would also hand the model write access to it.

- **`db_query` and `db_execute` reach your real databases, and reads are not
  confirmed.** The `db_*` tools (`mcp/tools/database.js`) are a generic SQL
  client over the connections you configure in Settings → Database connections
  — SQLite, Postgres, MySQL and SQL Server, including production systems on
  your network. `db_execute` (writes and DDL) is confirm-before-write and
  refuses read-only connections. `db_query` and `db_schema` are **not**
  confirmed: the model may issue any `SELECT` / `WITH` / `EXPLAIN` / `PRAGMA` /
  `SHOW` against any configured connection, at any time, without asking, and
  the rows enter the conversation — and therefore whatever provider that
  conversation runs on. The row cap (200 default, 1000 max) limits one call, not
  how many calls a turn makes. Marking a connection read-only stops writes; it
  does not stop reading. SQL Server has no read-only transaction, so there
  Aperio refuses a read that holds a second statement or a word that can change
  data (`lib/db-connect/mssql-read.js`); a database user with read rights only
  is the stronger protection. Give Aperio a database account with the narrowest
  grants that make the connection useful, and do not point it at a database
  whose contents you would not send to your configured AI provider.

- **On the built-in `aperio` connection, `db_query` reads only a fixed list of
  tables** (`lib/db-connect/aperio-guard.js`). Settings (which hold API keys),
  confirm tokens, pending memories, agent jobs and the agent's own memories are
  refused, and so is each new table until it is put on the list. A cloud model
  also cannot read the `memories` table or the wiki tables with SQL; it uses
  `recall` and the wiki tools, which hold back private memories and each wiki
  article that lists one as a source. Two limits: `db_schema` still shows the names and
  columns of all tables, and a local model can read every memory, also the
  private ones.

- **Fixed after `0.81.6`: six security problems.** Versions up to and including
  `0.81.6` have all of them. Upgrade to a later version.
  - A sandboxed script could write a file outside the sandbox through a planted
    link (`run_node_script`).
  - `db_query` could read API keys and confirm tokens from Aperio's own
    database, and could give private memories to a cloud model.
  - `APERIO_AUTH_TOKEN` did not protect API paths written with capital letters.
    The full login (`APERIO_REQUIRE_AUTH=on`) was not affected.
  - `fetch_url` could reach private addresses written as IPv6.
  - `db_query` could run a hidden second statement on SQL Server and Postgres.
  - `git clone` from github.com through `run_shell` saved `GITHUB_TOKEN` in the
    `.git/config` of the new folder. **An upgrade does not clean old clones.**
    Look for `x-access-token` in the `.git/config` files of repos that Aperio
    cloned. If you find it, revoke the token on GitHub, make a new one, and
    remove the login from the saved URL with `git remote set-url`.
  - Chat markdown rendered an external image in model/tool output as an
    auto-loading `<img>`, which could silently fetch a tracker or exfil URL;
    it now renders as a link. A crafted image `src`/`href` could also be
    re-entered by a later inline pass and break out of its attribute.
  - The job-done and handoff status banners put server/agent text (job id,
    model, error, path) into the page without escaping it.
  - `export_data`/`import_data` wrote to or read from any model-chosen path,
    outside the allowed folders.

- **One CDN asset remains, and it is a network dependency as well as a
  hash-pinned one.** The Mermaid bundle in `index.html` is now the only asset
  Aperio loads from jsDelivr; Prism, D3 and Bootstrap Icons are all served from
  Aperio itself out of their pinned npm packages. Prism and Bootstrap Icons were
  vendored for the same reason: Subresource Integrity does not cascade, so a
  hash on the thing you request says nothing about what that thing goes on to
  request — `prism-autoloader` injects grammar `<script>` tags at runtime, and
  the icon stylesheet fetches `.woff2` font files. Both sets of sub-resources
  arrived unverified. Serving them locally removes the CDN from those paths
  entirely, and the Content-Security-Policy now trusts `cdn.jsdelivr.net` in
  `script-src` only — never in `style-src` or `font-src`.

  Mermaid's own pin *is* verified: `npm run check:sri` (`scripts/check-sri.js`,
  run by `.github/workflows/ci.sri-pins.yml` on any change to `public/*.html`
  and again weekly) fetches each pinned asset, recomputes its digest, and
  rejects a hash that no longer matches the bytes or that disagrees between
  pages. What SRI cannot address is the request itself: rendering a page that
  contains a Mermaid diagram still contacts a third-party CDN, which sees your
  IP address, and a fully air-gapped install will not render those diagrams.
  If that matters to you, vendor Mermaid the same way — it is a dependency add
  and one route in `lib/server/setupRoutes.js`.

---

## 🚨 Reporting a Vulnerability

**Please do NOT open a public GitHub issue for security vulnerabilities.**

### How to report

1. Go to the **[Security Advisories](../../security/advisories/new)** tab and open a private advisory

### What to include

- A clear description of the vulnerability
- Steps to reproduce it
- Affected version(s)
- Potential impact (what an attacker could do)
- Any suggested fix (optional but appreciated!)

### What happens next

| Timeline | What to expect |
|----------|---------------|
| **Within 48 hours** | Acknowledgement of your report |
| **Within 7 days** | Initial assessment and severity rating |
| **Within 30 days** | Patch released (for confirmed vulnerabilities) |
| **After patch** | Public disclosure + credit to reporter (if desired) |

### Severity ratings we use

| Level | Examples |
|-------|---------|
| 🔴 **Critical** | Remote code execution, auth bypass |
| 🟠 **High** | Privilege escalation, data exposure |
| 🟡 **Medium** | Limited data leak, partial bypass |
| 🟢 **Low** | Minor info disclosure, edge cases |

---

## 🙏 Responsible Disclosure

We follow coordinated disclosure — we ask that you give us reasonable time 
to patch before making any vulnerability public. In return, we commit to 
responding promptly, keeping you updated, and crediting your contribution 
in the release notes if you'd like.

Thank you for helping keep this project safe! 💙
