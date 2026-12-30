# Agents 2 Developer (A2D)

Suggestions, recommendations and housekeeping from AI sessions to the developer.
What is broken or hanging goes in `id/reference/tech-debt.md`.

**Rules for agents:** log an off-path idea here in one line, announce it in one line, do
not ask. One line per entry: date, what, where. No stories: put the details in
the issue. Delete an entry when it is fixed or becomes an issue or a plan.

```markdown
## <Topic>

- <YYYY-MM-DD> <suggestion> — <why> (`path`)
```

## Config

- 2026-10-22 Five indexing tunables are module constants, not `lib/config.js` keys: `DEFAULT_SLICE_MS`, `DEFAULT_CHECK_EVERY` (`lib/helpers/timeSlice.js`), `IDLE_TERMINATE_MS`, `MAX_CONSECUTIVE_FAILURES` (`lib/helpers/extractorPool.js`), `RESOLVE_BATCH` (`lib/codegraph/backends/sqlite.js`). Needs `npm run gen:env`.
- 2026-12-30 To decide: how to handle settings we remove. Today a person must add the name to `RETIRED_KEYS` (`lib/config.js`), and then Aperio deletes its saved value at start. Nothing reminds us, and the list only grows. Options: a test that fails when a key leaves the registry without being in the list, or a rule in `AGENTS.md`; and when to drop old names. From #661.

## Performance

- 2026-08-02 Any context trim clears the whole `doc_batch` dedup cache. If re-reads show up in profiling, clear only the entries that left the window.

## Code duplication

- 2026-12-07 `lib/docgraph/chunk.js` has its own `chars / 4` token guess. Moving it to `lib/memory/tokenCount.js` changes chunk size and needs a re-index decision. Related: #631.

## Refactor

- 2026-10-30 `lib/agent/index.js`: `createAgent()` is one big closure with shared mutable state. Before any split, hoist that state into an explicit object, with `npm run test:harness` green at each step.

## UX

- 2026-12-24 Short command replies in the terminal ("bye", "unknown command", `/status` labels, usage lines) are still English (`lib/terminal/shared.js`, `proxy.js`, `standalone.js`, `ui.js`), and so are labels that the server sends (`lib/agent/tool-hooks.js`). Use `resolveStrings(lang)`, as `cliEmitter.js` does.

## aperio.live

- 2026-12-30 Turn on `APERIO_TRUSTED_PROXIES` on the Pi — until then one visitor can still block sign-in for all (F-R4-A23-1, #722). First check on the Pi which address Aperio gets in `X-Forwarded-For`; Traefik probably needs `forwardedHeaders.trustedIPs` too. Then set the key in `k8s/configmap.yaml` and run `sudo ./k8s/deploy.sh`.
