# Tests: script sandbox

Plan: `trash/plans/script-sandbox/script-sandbox.md`. Live checks use local models only (llama.cpp). Every live run uses a scratch work folder, a scratch DB and a non-default port, and cleans up after.

## Coverage map

| Plan step | Test group | Coverage |
|---|---|---|
| 0 Spike | T0 Skill matrix | every bundled skill, macOS + Linux, start cost |
| 1 Clean env | T1 Env | no secrets in children, git token still works |
| 2 Sandbox wrapper | T2 Boundary | read, write, deny list, network, fail closed |
| 3 Network ask | T3 Network ask | allow once, always, deny, headless, timeout |
| 4 File ask | T4 File ask | card path, rerun scope, add folder |
| 5 Defaults | T5 Config | defaults per OS, gen:env, shell switch |
| 6 Windows | T6 Windows | confirm per run, clean env |
| 3 LibreOffice tool | T8 Office | each job, path checks, no free flags |
| 4 git init | T9 Git init | init + commit, no hooks |
| 5 claude-code | T10 Claude Code | read/network blocked in a claude-code turn |
| 6 Network ask | T3 | (see above) |
| 7 File ask | T4 | (see above) |
| 8 Defaults | T5 | (see above) |
| 9 Windows | T6 | (see above) |
| 10 Docs | T7 Docs | checklist |

## Test cases

### T0 Skill matrix (manual, recorded in the issue)

- **T0.1 every skill runs sandboxed** — Setup: srt pinned, policy from the plan, scratch allowed folder. Run each bundled skill's normal task. Assert: output file made and valid; list every extra read path needed. Edge: skill that calls `soffice`; skill with Python user packages.
- **T0.2 start cost** — Run `node -e 0` 50 times wrapped and not wrapped. Assert: record median and p95 extra ms. Edge: first call after MCP start.
- **T0.3 container** — Same as T0.1 in the Docker image. Assert: record which srt mode works.

### T1 Env (unit + integration)

- **T1.1 no secrets reach a script** — Setup: `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, `DEEPSEEK_API_KEY`, `FOO_SECRET` set in the MCP env. Run a `.js` and a `.py` that print their env. Assert: none of those names in the output; `PATH`, `HOME` present.
- **T1.2 run_shell child env** — Same check through `run_shell` with `node` and `env`-like output. Assert: same as T1.1.
- **T1.3 git token still injected** — `run_shell` git fetch to a bare `https://github.com/<owner>/<repo>.git` URL in a test double. Assert: token is used for git only; a non-git child never sees it.
- Edge: empty `PATH` in the parent; Windows `Path` casing.

### T2 Boundary (integration, macOS + Linux; skip with a reason when srt is not available)

- **T2.1 read outside is blocked** — Script reads a file in a scratch folder under `HOME` that is not allowed. Assert: `EPERM`/`EACCES`, no content returned.
- **T2.2 read inside works** — Script reads a file in the allowed folder. Assert: content returned.
- **T2.3 deny list beats allow** — `.env` inside an allowed folder. Assert: blocked, no ask card.
- **T2.4 write outside is blocked** — Assert: file not created.
- **T2.5 network blocked by default** — Script fetches a host not on the list, with the ask callback set to deny. Assert: 403 / connection refused.
- **T2.6 child of a child** — Script spawns `cat` on a blocked file. Assert: blocked.
- **T2.7 fail closed** — Make srt start fail (missing `bwrap` on Linux / forced error). Assert: tool refuses with a clear message; nothing runs unsandboxed.
- **T2.9 git hook in an allowed repo (Linux + macOS)** — An allowed folder holds a git repo with `.git/hooks`. Script writes `.git/hooks/pre-commit`. Assert: blocked, file not on disk.
- **T2.10 repo made during the run** — Script runs `git init x` then writes `x/.git/hooks/pre-commit`. Assert: blocked, or the hook never runs outside the sandbox (Aperio git uses `core.hooksPath=/dev/null`).
- **T2.8 allowed list refresh** — Add a folder in Settings after start. Assert: next call can read it, no restart.
- Edge: symlink from an allowed folder to `~/.ssh`; path with `..`; folder name with `[ ]` or `*`.

### T3 Network ask (integration)

- **T3.1 allow once** — Ask answers allow once. Assert: request succeeds; a second run asks again.
- **T3.2 always allow** — Assert: domain saved to `APERIO_SANDBOX_ALLOWED_DOMAINS`; next run does not ask.
- **T3.3 deny** — Assert: 403 with the reason text; model sees the reason.
- **T3.4 headless** — `APERIO_BENCHMARK_RUN=1` / scheduled job. Assert: deny at once, no card.
- **T3.5 timeout** — No answer. Assert: deny after the timeout; script not hung.
- **T3.6 two chats** — Allow once in chat A. Assert: chat B still asks.

### T4 File ask (integration + UI)

- **T4.1 card names the path** — Assert: the blocked path in the card equals the real path.
- **T4.2 allow once reruns with that path only** — Assert: the rerun reads that path; a second blocked path is still blocked.
- **T4.3 add folder** — Assert: folder in the allowed list; card text says read and write.
- **T4.4 deny** — Assert: model gets a clear refusal; no rerun.

### T5 Config

- **T5.1 defaults** — macOS/Linux fresh config: sandbox on, `run_shell` in the tool list. Windows: `run_shell` not in the list.
- **T5.2 shell off still works** — `APERIO_ENABLE_SHELL=0`: `run_shell` absent and refuses.
- **T5.3 sandbox off** — `APERIO_SANDBOX=off`: scripts ask before each run (same as Windows); env still clean.
- **T5.5 container mode** — `/.dockerenv` present or `KUBERNETES_SERVICE_HOST` set, `APERIO_SANDBOX=auto`. Assert: no srt start; each script asks first; `run_shell` not in the tool list; env clean.
- **T5.6 no k8s token** — Assert: the pod spec in `k8s/` has `automountServiceAccountToken: false`; in a live pod `/var/run/secrets/kubernetes.io/serviceaccount` does not exist.
- **T5.4 gen:env** — `npm run gen:env:check` green.

### T6 Windows (CI windows runner + manual)

- **T6.1 confirm per run** — Assert: a confirm card before each script; deny means no run.
- **T6.2 clean env** — Same as T1.1 on Windows.

### T7 Docs (review checklist)

- `SECURITY.md` sandbox section matches the code and names the Windows gap.
- `FEATURES.md`, `README.md`, `CHANGELOG.md`, `id/reference/mcp-tools.md`, `id/reference/architecture.md` updated.
- `db/memory-seed.js` shell text updated.
- #680 and #647 closed with a link here.

### T8 Office tool (integration; skip with a reason when LibreOffice is not installed)

- **T8.1 docx → pdf** — Input in an allowed folder. Assert: PDF in the output folder, 1+ pages.
- **T8.2 pptx → pdf → pictures** — Assert: PDF made by the tool; `pdftoppm` in the sandbox makes the pictures.
- **T8.3 recalc** — xlsx with `=A1+A2`. Assert: cached value `5` after the job.
- **T8.4 accept changes** — docx with a tracked change. Assert: no tracked changes left.
- **T8.5 path outside** — Input in `~/x` (not allowed). Assert: refused, LibreOffice not started.
- **T8.6 no free flags** — Extra args like `-env:` or a macro URL. Assert: rejected by the schema.
- **T8.7 real profile untouched** — Assert: `~/Library/Application Support/LibreOffice` (or `~/.config/libreoffice`) not changed by any job.
- **T8.8 no duplicate path** — Assert: `soffice` not in the `run_shell` allowlist; one `office/soffice.py` left (or none).
- Edge: two jobs at once; a 0-byte file; a file name with spaces.

### T9 Git init (integration)

- **T9.1 init + commit** — `run_shell` `git init repo`, then add/commit. Assert: works.
- **T9.2 no hooks** — Assert: `.git/hooks` empty; a script cannot write `.git/hooks/pre-commit`.
- **T9.3 path outside** — `git init ~/x`. Assert: refused.

### T10 Claude Code provider (integration; no live cloud call — use a stub of the SDK or record the options passed)

- **T10.1 sandbox or no Bash** — Assert: the options passed to the SDK turn on its sandbox with the same policy, or remove built-in Bash.
- **T10.2 boundary** — With the SDK sandbox: a Bash call that reads `~/.ssh` fails. (Run by hand with the user's subscription only if the developer asks.)

### Live check (local model only)

- With llama.cpp: ask for a pptx deck, then a task that reads `~/Documents/x.txt` (not allowed). Assert: deck works with no card; the read shows the file card.

## Execution order

T1 → T0 → T2 → (T8, T9, T10 in any order) → (T3, T4 in any order) → T5 → T6 → T7. T1 needs no srt, so it lands first.

## Required setup

- srt pinned exact version in `package.json`.
- Linux: `bubblewrap`, `socat`, `ripgrep`. macOS: `/usr/bin/sandbox-exec`.
- LibreOffice for T8 (skip with a reason when missing).
- Scratch HOME-like folder for T2 so no real user files are read.
- A local HTTP server on a scratch port for T2.5 / T3 (no internet in tests).
