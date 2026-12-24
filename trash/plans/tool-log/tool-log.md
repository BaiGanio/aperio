# Tool log inside the saved chat

Status: draft 2, 2026-12-24. No issue yet. Tests: `trash/plans/tool-log-tests.md`.
Draft 1 used a separate daily log file for all calls. The developer replaced it: the saved chat is the record.

## Objective

Keep every tool call, approval and error of a chat inside that chat's own file, so the developer can answer "what did the agent do here, and did it work?" from one place.

## The problem today

- Saved chats keep only text. Tool calls and results are dropped (`toReadableMessages`, `lib/helpers/sessions.js:140`).
- A shell command that works is printed to the console only (`mcp/tools/shell.js:605`).
- `var/logs/<session-id>.log` mostly repeats `var/logs/error-YYYY-MM-DD.log`. A few errors go only to the chat log, for example a failed handoff write (`lib/emitters/handlers/ws/handoff.js:47`). Tool errors go only to the daily log, with no chat ID (`lib/agent/index.js:591`).
- `var/llamacpp/<session-id>.log` is deleted after 1 day, but its chat lives 90 days.
- A resumed chat gets no llama.cpp log: only `createSession` calls `beginSessionLog`. That function also empties the file, so it cannot be called again as it is.

## Decision

| Record | Home | Lives |
|---|---|---|
| Tool calls, approvals, sandbox answers | `tools` list in `var/sessions/<session-id>.json` | as long as the chat |
| Chat errors | `errors` list in the same file, and the daily error log | chat / 30 days |
| All errors | `var/logs/error-YYYY-MM-DD.log`, now with `sessionId` when known | 30 days |
| llama.cpp output of a chat | `var/llamacpp/<session-id>.log` | as long as the chat |
| llama.cpp output, live | `var/llamacpp/server.log` | until llama.cpp starts again |
| `var/logs/<session-id>.log` | removed | - |

- The llama.cpp log stays its own file. It is written live, so it survives a crash.
- The new lists never go to the model. `messages` keeps its shape.
- They follow the chat: encrypted with `APERIO_SESSION_KEY`, deleted with the chat.
- No new config key and no database migration.

### One entry in `tools`

| Field | Meaning |
|---|---|
| `ts` | ISO time at the end of the call |
| `event` | `call`, `approval` or `sandbox_answer` |
| `provider`, `model` | who asked |
| `tool` | tool name |
| `target` | path, URL without query, shell command, or repo; else `null` |
| `argKeys` | argument names only |
| `outcome` | `ok`, `error`, `refused`, `aborted`, or the user's choice |
| `ms`, `resultBytes` | duration and result size |
| `error` | first line, max 200 characters, on failure only |

No file contents, memory text, SQL or tool results. `target` (max 300 characters) and `error` pass through `redactSecrets` before the cut. Do not use the `summarizeArgs` fallback: it can return memory text.

Each list keeps its newest 1,000 entries, plus a count of dropped ones.

## Diagram

```mermaid
graph TD
    M[Model asks for a tool] --> C[callTool in lib/agent/index.js]
    B[Codex items, Claude Code built-in tools] --> R
    C --> R[Tool entry: safe fields only]
    U[User approves, rejects, answers sandbox] --> R
    E[Chat error] --> D[(var/logs/error-DATE.log)]
    E --> J
    R -->|end of each turn| J[(var/sessions/ID.json)]
    L[llama-server] --> S[(var/llamacpp/server.log)]
    S -->|live copy| K[(var/llamacpp/ID.log)]
    J -->|chat deleted or 90 days old| X[Delete both]
    K --> X
    R -.->|Phase 2: no chat| N[(var/logs/tools-no-chat-DATE.jsonl)]
```

## Model recommendation

- **Recommended:** Claude Sonnet 5.6 through the `claude-code` provider.
- **Why:** small, well-tested edits, but they touch the agent loop and saved chats, so precision matters.
- **Estimate (a guess, not measured):** about 1.2M input and 80k output tokens for both phases.
- **Cost:** $0 extra on the subscription. By API, about $3.20 at the cached Sonnet 5 price ($2 in, $10 out per 1M, `var/pricing-cache.json`), with no cache discount. The Sonnet 5.6 price was not checked.
- Live checks use local models only.

## Phase 1: the chat file is the record

Write the tests of each step first and see them fail.

### 1. Safe chat writes and `appendSessionEvents`

- Make the session `write` atomic: write a temporary file, then rename it. Today a crash during the write can break the whole chat file, and we will now write more often.
- Add `appendSessionEvents(id, { tools, errors })` to `lib/helpers/sessions.js`, with the 1,000 limit.

**Works when:** entries survive finalise, resume and encryption, and old chat files still load. Tests: T1.

### 2. Build a safe entry

New `lib/helpers/toolEvent.js`. Reuse `redactSecrets`. Move the `run_shell` step-joining code out of `summarizeArgs` (`lib/agent/toolActivity.js`) into a shared function used by both.

**Works when:** planted secrets and content are not in the entry. Tests: T2.

### 3. Record at `callTool`

- Add an `onToolEvent` callback to the last argument of `callTool` (`lib/agent/index.js:555`) and to the `runAgentLoop` options. Every exit sends one entry: success, error, exception, refusal, bad JSON.
- Artifact reads and safety-budget stops do not reach `callTool`. Record them in `callToolHooked` (`lib/agent/tool-hooks.js:314`).
- `wsHandler.js`, `lib/terminal/standalone.js` and `lib/workers/roundtable.js` collect the entries and save them when the turn ends, also on error or stop. Take the chat ID at turn start, because branch and resume change it.
- Give the web socket handlers a `callTool` that records too (delete memory, save suggestion).

**Works when:** one call gives one entry in the right chat, and `npm run test:harness` is green. Tests: T3.

### 4. Codex and Claude Code

Record where their loops emit `tool_result`: all items in `codex.js`, built-in tools only in `claude-code.js`. An unfinished tool gets `aborted`.

**Works when:** recorded streams give one entry per tool, no doubles. Tests: T4.

### 5. Approvals and sandbox answers

Record in `handleConfirmAction`, `handleInterruptDecision`, `handleSandboxAsk` and `handleSandboxNetAnswer` (`lib/emitters/handlers/ws/interrupts.js`), and in the terminal confirm path. Decisions through the HTTP API use the `session_id` of the interrupt row, when it has one.

**Works when:** each decision leaves one entry. Tests: T5.

### 6. Remove `var/logs/<session-id>.log`

- Replace `createSessionLogger` with a small function that keeps `.error(message, meta)`. It writes to the daily log with `sessionId`, and to the chat's `errors` list.
- Delete the second `logger.error` call where both are used today, so the daily log has each error once.
- Add `sessionId` to tool errors in the daily log.
- Keep the code that deletes an old chat log with its chat.

**Works when:** no new chat log file appears, and each chat error is in both homes once. Tests: T6.

### 7. llama.cpp log lives as long as its chat

- The daily pruner skips a log when `var/sessions/<session-id>.json` exists. Logs with no chat still go after `LLAMACPP_LOG_RETENTION_DAYS`.
- When a chat is resumed, add it to the live copy again, and append. Do not empty the old log.
- Cap one chat's log at 20 MB: keep the newest part. Today only the 1-day limit bounds it.
- Change the help text of `LLAMACPP_LOG_RETENTION_DAYS` in `lib/config.js` (**fragile zone: get the developer's OK**). Run `npm run gen:env` and `npm run gen:env:check`.

**Works when:** a 60-day-old chat still has its log, and deleting the chat deletes it. Tests: T7.

### 8. Keep short chats that used tools

`finaliseSession` throws away trivial chats. Keep a chat when the model called a tool or the user answered an approval in it.

**Works when:** a one-message chat that ran a shell command is still in History. Tests: T8.

### 9. Reader

`npm run logs:chat -- <session-id>` prints the tool calls and errors of one chat in time order, with `--failed` as a filter. It uses `getSession`, so encrypted chats work.

**Works when:** one command shows what a chat did. Tests: T9.

### 10. Live check

Scratch folder, scratch database, non-default port, local model. Run one read, one shell command, one failed call and one rejected approval. Then clean up.

**Works when:** the reader shows all four. Tests: T10.

## Phase 2: the two known limits

Phase 1 ships with these two limits. They are planned work, not accepted gaps.

### Limit 1: a crash can lose data

**The problem:** Phase 1 saves tool entries when the turn ends. A crash during a turn loses that turn's entries. The chat text has a bigger gap today: it is saved mostly when the chat ends.

**Step 11. Save during the turn.**

- Save each tool entry when its call ends. The atomic write from step 1 makes this safe.
- Measure first: time one save with a 1 MB chat file. If p95 is over 5 ms, save at most once per second instead.
- For a call that can change something (shell, scripts, file writes, database), save a `started` entry **before** it runs, and update it after. Then a crash still shows what was running.
- Save the chat text at the end of each turn in a `checkpoint` field. `finaliseSession` removes it. `getSession` uses it only when the chat never ended, so messages cannot appear twice.

**Works when:** after `kill -9` during a tool call, the chat file loads, has the finished calls, and shows the running one as `started`. Tests: T11.

### Limit 2: some calls have no chat

**The problem:** these calls have no chat file to go to:

- background workers (`infer.js`, `deduplicate.js`);
- scheduled jobs. `agent_runs` saves tool names for AI jobs, but no targets or outcomes, and no tool names for fixed-step jobs;
- outside apps that use Aperio's MCP server, for example Claude Desktop.

**Step 12. One small file for calls with no chat.**

- Write the same entry, plus `source` (`worker:<name>`, `job:<id>`, `mcp-external`), to `var/logs/tools-no-chat-YYYY-MM-DD.jsonl`. File mode `0600`. Delete by `APERIO_LOG_RETENTION`, so no new key.
- Share the "private folder, append one line" code with `lib/helpers/egressLog.js`. Do not copy it.
- Workers and jobs use `onToolEvent` from step 3.
- For outside apps, record in the wrapper that already surrounds every MCP tool (`mcp/allowed-folders.js`). Skip Aperio's own child (`APERIO_PROC_ROLE=mcp`) and the child that Codex starts, or calls are recorded twice.
- **Check first:** does Codex pass `APERIO_PROC_ROLE` to its MCP child? If not, set it in the `mcp_servers.aperio.env` arguments.
- The reader gets `--no-chat`.

**Works when:** every tool call has exactly one home: its chat, or this file. Tests: T12.

## Out of scope

- A tool history panel in the web UI. It needs a standalone preview first.
- A tamper-proof (sealed) log.
- Splitting llama.cpp output between chats that run together.
- The empty `sessionId` in `egress.log`. The chat file now holds the URL of each fetch.

## Risks

| Risk | Mitigation |
|---|---|
| Broken chat file loses chat and log together | Atomic write comes first (step 1); crash test (T11) |
| Tool entries reach the model on resume | Separate lists; test the resume text (T1) |
| Private text gets into an entry | Fixed list for `target`, names only, redaction (T2) |
| A shell command holds private text that redaction does not know | Same protection as the chat text; say so in `SECURITY.md` |
| Entries land in the wrong chat after branch or resume | Take the ID at turn start (T3) |
| llama.cpp logs fill the disk | 20 MB cap; deleted with the chat (T7) |
| llama.cpp logs are plain text for 90 days, even when chats are encrypted | Say so in `SECURITY.md`; `APERIO_NO_LLAMA_LOG` turns the log off |
| Big chat files slow each save | 1,000-entry limit; measure in step 11 |
| Deleting a chat deletes its record | Accepted: this is the chosen design. The daily error log still has the errors for 30 days |

## Doc updates

Ask the developer before each edit: `CHANGELOG.md`, `FEATURES.md`, `SECURITY.md`, `id/reference/architecture.md`, `id/reference/troubleshooting.md`, and the `diagnose-runtime-logs` skill (it names the removed file). `docs/config-reference.md` is generated.
