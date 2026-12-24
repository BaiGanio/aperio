# Tests: tool log inside the saved chat

Plan: `trash/plans/tool-log/tool-log.md`. Write each group first and confirm it is red.

## Coverage map

| Plan step | Test group | Coverage |
|---|---|---|
| 1 Safe writes, append | T1 Integration | shape, resume, encryption, limit |
| 2 Safe entry | T2 Unit | fields, privacy |
| 3 callTool | T3 Integration + harness | every exit, right chat |
| 4 Codex, Claude Code | T4 Integration | recorded streams, no doubles |
| 5 Approvals | T5 Integration | every decision |
| 6 Remove chat log file | T6 Integration | both homes, no doubles |
| 7 llama.cpp log | T7 Integration | lifetime, resume, cap |
| 8 Short chats | T8 Integration | keep or discard |
| 9 Reader | T9 Integration | output, filter, encryption |
| 10 Live check | T10 Manual | real local model |
| 11 Limit 1: crash | T11 Integration + manual | kill during a call, checkpoint |
| 12 Limit 2: no chat | T12 Integration | workers, jobs, outside apps |

## Required setup

- A temp folder as `APERIO_RUNTIME_ROOT`. Set it, and any database variable, before the import.
- Old chat files as fixtures, with no `tools` or `errors` list.
- Recorded Codex and Claude Code streams from the existing provider tests.
- A fake clock for retention tests.

## Test cases

### T1 Safe writes and append

- **T1.1 entries survive the chat's life** — Input: append, finalise, resume, append, finalise. Expected: all entries, in order. Assert: exact list. Edge: an unknown chat ID does nothing and does not throw.
- **T1.2 old chats still load** — Input: a file with no new lists. Expected: it loads and accepts an append. Assert: `messages` is unchanged. Edge: a corrupt file.
- **T1.3 model never sees entries** — Input: a chat with a marker in `tools` and `errors`. Expected: no marker in `buildResumeContext`. Assert: text search. Edge: a chat with a summary and one without.
- **T1.4 encryption** — Input: `APERIO_SESSION_KEY` set. Expected: raw file has no marker; `getSession` returns it. Assert: both. Edge: the key is added later.
- **T1.5 limit** — Input: 1,005 entries. Expected: newest 1,000, dropped count 5. Assert: first and last entry. Edge: exactly 1,000.
- **T1.6 atomic write** — Input: a write that fails before the rename. Expected: the old file is whole. Assert: it parses; mode is `0600`. Edge: a leftover temporary file is not listed as a chat.

### T2 Safe entry

- **T2.1 fields** — Input: a good `read_file` call. Expected: only planned fields. Assert: exact key set. Edge: no arguments; no known target gives `null`.
- **T2.2 content never leaks** — Input: `write_file`, `remember`, `db_execute`, `describe_image` with a marker in content, memory, SQL and base64. Expected: no marker. Assert: search the raw entry. Edge: marker in an unknown argument.
- **T2.3 secrets are hidden** — Input: an API key in a command, `?token=` in a URL, a GitHub token in an error. Expected: redacted or removed. Assert: no secret. Edge: a secret that crosses the length limit.

### T3 callTool

- **T3.1 one entry for each exit** — Input: success, `isError`, exception, refusal, bad JSON. Expected: `ok`, `error`, `error`, `refused`, `error`. Assert: five entries. Edge: host tool; image result; a callback that throws does not break the call.
- **T3.2 right chat** — Input: a turn, then branch or resume, then a turn. Expected: each entry in its own chat. Assert: both files. Edge: two sockets on one chat.
- **T3.3 stopped turn** — Input: the user stops after one call. Expected: that entry is saved. Assert: one entry. Edge: the provider throws.
- **T3.4 calls that skip callTool** — Input: an artifact read and a safety-budget stop. Expected: `ok` and `refused`. Assert: one entry each. Edge: repeated-call stop.
- **T3.5 all entry points** — Input: web, terminal, round table. Expected: entries in each chat file. Assert: count. Edge: a round table with two models records the right model.
- **T3.6 harness** — Assert: `npm run test:harness` exits 0.

### T4 Codex and Claude Code

- **T4.1 Codex** — Input: a stream with shell, MCP, search and file items. Expected: four entries. Assert: names and outcomes. Edge: `declined` is not `ok`; an item with no ID makes no false entry.
- **T4.2 Claude Code** — Input: one built-in tool and one Aperio tool. Expected: two entries, not three. Assert: count by tool. Edge: an error result.
- **T4.3 unfinished** — Input: the stream ends early. Expected: `aborted`. Assert: one entry. Edge: several open tools.

### T5 Approvals

- **T5.1 decisions** — Input: approve, edit, reject, respond. Expected: one entry each. Assert: tool and choice. Edge: an expired ID does not record "approved".
- **T5.2 sandbox** — Input: once, folder, always, deny. Expected: one entry each. Assert: `event` and choice. Edge: invalid choice.
- **T5.3 HTTP and terminal** — Input: a decision through each. Expected: an entry in the right chat. Assert: chat ID. Edge: an interrupt row with no `session_id`.

### T6 Remove the chat log file

- **T6.1 no file** — Input: a chat with an error. Expected: no `var/logs/<session-id>.log`. Assert: folder list. Edge: an old log file is still deleted with its chat.
- **T6.2 both homes, once** — Input: a failed handoff write. Expected: one line in the daily log with `sessionId`, one entry in `errors`. Assert: counts. Edge: an error after the chat was discarded is still in the daily log.
- **T6.3 redaction** — Input: a secret in an error. Expected: hidden in both homes. Assert: no secret. Edge: a secret in `meta.stack` or `meta.err`.

### T7 llama.cpp log

- **T7.1 lives with the chat** — Input: a 60-day-old log with a chat, and a 2-day-old log with none. Expected: only the second is deleted. Assert: file list. Edge: a chat file that cannot be decrypted still protects its log.
- **T7.2 goes with the chat** — Input: delete a chat; prune an old chat. Expected: its log is gone. Assert: both paths. Edge: a pinned chat keeps its log.
- **T7.3 resume appends** — Input: a log with text, then resume, then new server output. Expected: old text, then new. Assert: content. Edge: the old log is missing.
- **T7.4 cap** — Input: more than 20 MB. Expected: newest part kept. Assert: size and last line. Edge: `APERIO_NO_LLAMA_LOG` on makes no file.
- **T7.5 config gate** — Assert: `npm run gen:env:check` exits 0.

### T8 Short chats

- **T8.1 kept** — Input: one message and one model tool call. Expected: the chat is saved. Assert: `getSession` finds it. Edge: only an approval.
- **T8.2 discarded** — Input: a greeting only. Expected: discarded as today. Assert: not found. Edge: the start-up `recall` alone does not keep a chat.

### T9 Reader

- **T9.1 output** — Input: a chat with calls and errors. Expected: time order. Assert: lines. Edge: `--failed`; an encrypted chat; an unknown ID gives a clear message and exit 1.

### T10 Live check (manual, local model only)

- **T10.1 real turn** — Input: one read, one shell command, one failed call, one rejected approval. Expected: the reader shows four. Assert: a marker inside the read file is not in `tools`. Edge: resume, one more call, read again.
- **T10.2 clean up** — Assert: no process left; `git status --short` shows only planned changes.

### T11 Limit 1: crash

- **T11.1 kill during a call** — Input: a child process that finishes two calls, then gets `kill -9` during a third, slow script. Expected: two finished entries and one `started`. Assert: file parses. Edge: kill during the save itself.
- **T11.2 chat text checkpoint** — Input: two finished turns, then `kill -9`. Expected: `getSession` returns both turns. Assert: messages. Edge: a normal end leaves no `checkpoint` and no double messages; resume after a crash.
- **T11.3 save time** — Input: 200 saves of a 1 MB chat, plain and encrypted. Expected: a recorded median and p95. Assert: manual gate, p95 under 5 ms, or use the one-second limit. Edge: 5 MB chat.

### T12 Limit 2: no chat

- **T12.1 workers and jobs** — Input: one worker call, one AI job, one fixed-step job. Expected: one line each. Assert: `source`. Edge: a failed step.
- **T12.2 outside app** — Input: an MCP client with no Aperio role. Expected: one line, `mcp-external`. Assert: count is 1. Edge: a tool that throws.
- **T12.3 exactly one home** — Input: the same call through Aperio's child and the Codex child. Expected: it is in the chat only. Assert: no line in the no-chat file. Edge: the role variable is missing in the Codex child.
- **T12.4 private and pruned** — Input: files 29 and 31 days old. Expected: only the older one goes. Assert: mode `0600`; `egress.log` stays and keeps its shape. Edge: missing folder.

## Test execution order

1. T1 and T2.
2. T3 (needs T1, T2).
3. T4, T5, T6 and T8 (need T3). T7 can run at any time.
4. T9, then `npm run test:harness`, `npm test`, `npm run dup:check`, `npm run gen:env:check`.
5. T10. Phase 1 is complete here.
6. T11 and T12, then repeat the commands in item 4.
