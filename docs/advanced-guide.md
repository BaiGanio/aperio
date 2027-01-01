# Aperio advanced guide

The [README](../README.md) gets you started. This guide covers the options after that.

You can change most settings in the web UI: open **Config** in the side list.
Settings that Aperio needs before it starts (ports, database, encryption) live in `.env`:

```bash
cp .env.example .env
```

Every setting is described in the [configuration reference](config-reference.md).
If a value is in both places, the newest change wins. Set `APERIO_CONFIG_PRECEDENCE=env`
to make every value in `.env` fixed.

**Contents:**
[Install and update](#install-and-update) ·
[Postgres](#postgres) ·
[Cloud models](#cloud-models) ·
[Embeddings](#embeddings) ·
[Code and document graph](#code-and-document-graph) ·
[Folders, shell and sandbox](#folders-shell-and-sandbox) ·
[Database encryption](#database-encryption) ·
[Round table](#round-table) ·
[Export and import](#export-and-import) ·
[Development](#development)

## Install and update

On macOS and Linux, one command installs the latest release into `~/aperio` and starts it:

```bash
curl -fsSL https://raw.githubusercontent.com/BaiGanio/aperio/release/.github/lite/install.sh | bash
```

Run the same command again to update. Your data stays. To use another folder, set `APERIO_HOME`:

```bash
curl -fsSL https://raw.githubusercontent.com/BaiGanio/aperio/release/.github/lite/install.sh | APERIO_HOME=/path/to/aperio bash
```

The update replaces changed program files, so do not edit the code in that folder.
To work on the code, clone the repository as the README shows.

## Postgres

SQLite is the default. It needs no server and is right for one person.
Use Postgres with `pgvector` when several agents or machines share one memory.

**On your machine, with Docker:**

1. Copy `.env.example` to `.env`.
2. Change `POSTGRES_PASSWORD`, and put the same password into `DATABASE_URL`.
   Aperio refuses the example password.
3. Start the database from the repository root:

```bash
docker compose -f docker/docker-compose.yml --env-file .env up -d
```

4. Set `DB_BACKEND=postgres` in `.env` and start Aperio. It creates and updates the tables itself.

**On a hosted server:** Aperio does not find a remote database by itself. Name it in `.env`:

```env
DB_BACKEND=postgres
DATABASE_URL=postgresql://user:password@host:5432/dbname?sslmode=require
```

The server must allow the extensions `vector` and `pgcrypto`.

If Aperio cannot reach Postgres, it tries again for up to 30 seconds. Then it stops with an error.
It does not start with SQLite instead, so no memory goes to the wrong database.

If `DB_BACKEND` is not set, Aperio looks for the local `aperio_db` container. Only then can it start
with SQLite when Postgres fails.

### Move from Postgres 16 to 17

Aperio used Postgres 16 before. Postgres 17 cannot open the old data, so you must move it once.
A new install does not need this.

Not ready? Put `POSTGRES_TAG=pg16` into `.env`. Then Aperio stays on 16.

1. Stop Aperio. In the repository root, in a terminal:

```bash
pgbox() { docker compose -f docker/docker-compose.yml --env-file .env "$@"; }
POSTGRES_TAG=pg16 pgbox up -d --wait postgres
pgbox exec -T postgres pg_dump -U aperio -d aperio -Fc > aperio-pg16.dump
pgbox exec -T postgres psql -U aperio -d aperio -At < scripts/postgres-row-counts.sql > rows-16.txt
pgbox down
```

   For `docker/docker-compose.prod.yml`, use that file name in the first line.
   Never use `down -v`: it deletes the data.

2. Add this line to `.env`. It gives Postgres 17 a new, empty volume:

```env
POSTGRES_VOLUME=aperio_data_pg17
```

3. Start 17, put the data in, and compare the row counts:

```bash
pgbox up -d --wait postgres
pgbox exec -T postgres pg_restore -U aperio -d aperio --single-transaction --exit-on-error < aperio-pg16.dump
pgbox exec -T postgres psql -U aperio -d aperio -c ANALYZE
pgbox exec -T postgres psql -U aperio -d aperio -At < scripts/postgres-row-counts.sql > rows-17.txt
diff rows-16.txt rows-17.txt && echo "Same row counts"
```

4. If you see `Same row counts`, start Aperio and search for a memory.

**The way back:** the old volume `aperio_data` is not changed. Run `pgbox down`, remove
`POSTGRES_VOLUME` from `.env`, add `POSTGRES_TAG=pg16`, and start again. Memories saved after the
move are only in 17. Keep the old volume and `aperio-pg16.dump` until you are sure.
The dump file holds all your memories, so keep it private.

On k3s, use the steps in `k8s/k3s-instructions.md`, section 9.

Memories do not move between SQLite and Postgres by themselves. Use [export and import](#export-and-import).

## Cloud models

Aperio uses a local model by default. To use another one, choose the provider in
**Config** and add its key, or set it in `.env`:

| `AI_PROVIDER` | What you need |
|---|---|
| `llamacpp` | Nothing. Aperio downloads the engine and the model |
| `anthropic` | `ANTHROPIC_API_KEY` |
| `deepseek` | `DEEPSEEK_API_KEY` |
| `gemini` | `GEMINI_API_KEY` |
| `claude-code` | The `claude` command, logged in with a Claude subscription |
| `codex` | The `codex` command, logged in, or `CODEX_API_KEY` |

`npm run start:local` always asks for the local model. With a cloud provider in `.env`, start Aperio like this:

```bash
PORT=31337 npm start
```

With a cloud model, your messages and the memories it reads leave your machine.
Each memory has a level that decides this:

| Level | With a cloud model |
|---|---|
| `tier: 1`, normal (default) | It can leave your machine |
| `tier: 2`, sensitive | Aperio holds it back. With `APERIO_CLOUD_SENSITIVE_MODE=redact` it sends it without personal data |
| `tier: 3`, private | It never leaves your machine |

Tell the agent in the chat which level a memory must have.

## Embeddings

Embeddings let Aperio find memories by meaning. The default runs on your machine
and needs no key. To use Voyage AI instead:

```env
EMBEDDING_PROVIDER=voyage
VOYAGE_API_KEY=your-key
```

Voyage receives your normal memories, wiki articles, indexed files and search questions, with secrets
removed. It does not receive sensitive or private memories, wiki articles that use them, the agent's
own notes, or old chat turns: search finds those by words only.

`EMBEDDING_PROVIDER=none` turns embeddings off; search then uses words only.

After a change, Aperio rebuilds the index in the background. Until that is done, search is less exact.
To see the state, or to rebuild now:

```bash
npm run embeddings:reindex -- --status
npm run embeddings:reindex
```

## Code and document graph

Both are off by default. Turn them on in **Config** or in `.env`, then restart:

```env
APERIO_CODEGRAPH=on
APERIO_DOCGRAPH=on
```

- The **code graph** answers "where is this defined?" and "who calls this?". It reads JavaScript,
  TypeScript, Python, Go, Rust, Java, Kotlin, C, C++, C#, Ruby, PHP, Swift and shell scripts.
- The **document graph** searches Markdown, text, HTML, PDF, Word, Excel, PowerPoint and e-mail files.

They index the allowed folders and follow changes while Aperio runs.

## Folders, shell and sandbox

**Allowed folders.** The model can use files only in the folders you allow. There is one list, and it
gives **read and write** access. There is no read-only level. Change the list in the web UI.
`APERIO_ALLOWED_PATHS` fills it on the first start:

```env
APERIO_ALLOWED_PATHS=/Users/you/projects,/Users/you/documents
```

**Sandbox.** On macOS and Linux, scripts and shell commands run in a sandbox. There they cannot read your
home folder or secret files, and they reach only the sites in `APERIO_SANDBOX_ALLOWED_DOMAINS`.
Linux needs `bubblewrap`, `socat` and `ripgrep`. Without them, on Windows and in containers, Aperio asks before each script instead.

**Shell.** `APERIO_ENABLE_SHELL=auto` allows shell commands where the sandbox works, and in a container, where Aperio asks before each command.
`off` never allows them. `on` always allows them, also without a sandbox.

Read [SECURITY.md](../SECURITY.md) before you make Aperio reachable from other machines.

## Database encryption

```env
APERIO_DB_ENCRYPT=1
```

This encrypts the SQLite file with AES-256-GCM. An existing database is converted at the next start.

- The key is in the macOS Keychain, in `libsecret` on Linux, or protected by DPAPI on Windows.
- On Linux, install `libsecret-tools` first. Without it, the key goes into the file `~/.aperio/db.key`.
- **If you lose the key, you lose the data.** Make an [export](#export-and-import) first.
- While Aperio runs, an open copy is in the temporary folder of your system.
- It works for SQLite only. Postgres has its own encryption.

## Round table

Two agents work on one answer: the first one answers, the second one reviews. They stop when they agree
or when the round limit is reached.

```env
ROUNDTABLE_AGENTS=anthropic:claude-haiku-4-5-20251001,deepseek:deepseek-v4-flash
ROUNDTABLE_CHARACTERS=software-architect,code-reviewer
ROUNDTABLE_MAX_ROUNDS=3
```

Then use the **Discuss** button next to the send button, or `/discuss on` in a terminal that is connected
to a running server. Two different local models need enough memory for both; if there is not enough, the button stays off.

`ROUNDTABLE_CHARACTERS` is optional. The characters are files in [`id/characters/`](../id/characters/).
Add a Markdown file there to make your own.

## Export and import

The **Database** panel in the web UI has an **Export** and an **Import** button. The export is one JSON file.
It is not encrypted, so keep it in a safe place.

- The export holds memories, wiki articles, background jobs and Aperio's own notes.
- **Import** in the web UI reads memories, wiki articles and Aperio's own notes. It does not restore background jobs.
- You can import the same file two times. It makes no duplicates.
- One import in the web UI takes at most 50,000 memories and 50 MB. For a bigger file, ask the agent in the chat to
  import it with the `import_data` tool. That tool reads memories and wiki articles only.
- The export keeps the privacy level of each memory. A file from version 0.82.0 or older has no levels: after you
  import it, private memories are normal ones. Make a new export.
- Aperio builds the embeddings again after the import.

## Development

```bash
npm test                 # all tests, without a model
npm run test:unit        # only the unit tests
npm run test:harness     # after changes to the agent loop
npm run test:browser     # web UI tests in Chromium
```

Three rules save the most time:

1. **Settings** live in `lib/config.js`. After a change, run `npm run gen:env`. It writes `.env.example` and the
   configuration reference again.
2. **Database changes** need two files with the same name: one in `db/migrations/` (Postgres) and one in
   `db/migrations-sqlite/` (SQLite).
3. **Texts in the UI** need all 26 languages. Check them with `npm run i18n:check`.

More: [architecture](../id/reference/architecture.md) · [testing](../id/reference/testing.md) ·
[MCP tools](../id/reference/mcp-tools.md) · [troubleshooting](../id/reference/troubleshooting.md) ·
[rules for coding agents](../AGENTS.md)
