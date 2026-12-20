# Run scripts and the shell in an OS sandbox; ask the user at the edge

Replaces #680 and #647. Tests: `trash/plans/script-sandbox/script-sandbox-tests.md` (also in the first comment).

## Objective

`run_node_script`, `run_python_script` and `run_shell` must work by default for every provider (local and cloud), but stay inside the allowed folders, never see API keys, and ask the user before they touch a file or a site outside what is allowed.

## The problem today

- The script file must be in an allowed folder. After it starts, nothing limits it (`SECURITY.md:41-75`).
- It can read any file your user can read, connect to any host, and start other programs.
- It gets the full environment of the MCP process, with every provider API key and token (`mcp/tools/shell.js:294, 361, 441`).
- `run_shell` is off by default, so the model is weaker. Turning it on gives the model the same unlimited reach.

## Decision

- Wrap every child process that runs model-written code in an OS sandbox: `@anthropic-ai/sandbox-runtime` (srt, Apache-2.0). It uses `sandbox-exec` on macOS and `bubblewrap` on Linux. Claude Code uses the same library.
- The sandbox lives in the MCP tool handlers. So it covers every provider that uses Aperio's tools: llama.cpp (local), Anthropic, DeepSeek, Gemini.
- With the sandbox active, `run_shell` is on by default.
- **LibreOffice runs as one fixed Aperio tool, outside the sandbox** (decided 2026-12-20, after Step 0). It does only fixed jobs. The model cannot pass free flags or macros. Reason: `soffice` exits 1 with no output inside srt on macOS, and it is the only way to make good-looking PDFs.
- **`git init` runs in Aperio, outside the sandbox.** srt always blocks writes to `.git/config` and `.git/hooks` (that stops hook escapes).
- **In a container (Docker, k8s), the container is the box** (decided 2026-12-20, after Step 0). bubblewrap cannot start with default container settings, and we do not relax them. In a container: no inner sandbox, clean env (Step 1), ask before each script run (same as Windows), and the k8s service-account token is not mounted (`automountServiceAccountToken: false`; today `k8s/` does not set it, so the token is mounted). Scripts can still read Aperio's own data inside the container; `SECURITY.md` says so. Container detection reuses the check in `lib/helpers/selfRestart.js:31` (move it to a shared helper, do not copy it).
- **The `claude-code` provider must be covered too.** Today it runs the Agent SDK's built-in Bash with `bypassPermissions` (`lib/agent/providers/claude-code.js:214`), outside Aperio's tools.

## Policy

| Area | Allowed | Blocked | When blocked |
|---|---|---|---|
| Write | allowed folders, session workspace | everything else | ask the user |
| Read | allowed folders, session workspace, Aperio `skills/` + `node_modules/` + `package.json`, system folders (`/usr`, `/opt`, `/Library`, `/System`), Python user packages | the home folder and `/Volumes` outside the allowed list | ask the user |
| Read, always blocked | — | `.env*`, the Aperio database and key files, `~/.ssh`, `~/.aws`, `~/.config/gh`, keychains | refuse, no ask |
| Network | domains in `APERIO_SANDBOX_ALLOWED_DOMAINS` (default: `github.com`) | everything else | ask the user, live |
| Environment | `PATH`, `HOME`, `LANG`, `APERIO_AGENT_RUN`, `TMPDIR=<workspace>/.tmp`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_TEMPLATE_DIR=<empty dir>`, `NODE_USE_ENV_PROXY=1`, plus srt's proxy vars | every other variable | — |

### Network: how "ask" works

- srt sends all traffic of the sandboxed process through a local proxy.
- When the script connects to a host that is not on the list, srt calls an **ask callback**. The connection waits.
- Aperio shows the user a card: "The script wants to connect to `pypi.org`. Allow once / Always allow / Deny".
- Allow once: this run only (srt per-command allow list). Always allow: saved to `APERIO_SANDBOX_ALLOWED_DOMAINS`. Deny: the script gets a `403` with a reason.
- The script does not have to run again.
- No user to ask (scheduled agent jobs, benchmark runs), or no answer before the timeout: deny, with a reason the model can read.

### Files: how "ask" works

- The OS blocks the access. The script gets `EPERM`. It cannot wait mid-run.
- Aperio reads the blocked path (srt violation store on macOS; srt monitor and stderr on Linux).
- Aperio shows: "The script wanted to read `/x`. Allow once and run again / Add folder to allowed folders / Deny".
- "Add folder" uses the one allowed-folders list, so it grants read and write. The card says so.

## Diagram

```mermaid
graph TD
    M[Model: local or cloud] -->|tool call| H[MCP tool handler<br/>run_node_script / run_python_script / run_shell]
    H --> P[Policy builder<br/>allowed folders + deny list + domains]
    P --> E[Clean env<br/>no API keys]
    E --> S{Sandbox available?}
    S -->|macOS / Linux| W[srt wrap<br/>sandbox-exec / bubblewrap]
    S -->|Windows / container / missing deps| C[Confirm before each run<br/>shell stays off]
    W --> X[Child process]
    X -->|new host| N[srt proxy ask callback]
    N --> U[User card: allow once / always / deny]
    U --> N
    X -->|blocked file| V[Violation detector]
    V --> U2[User card: allow once + rerun / add folder / deny]
    U2 -->|allow| W
    X --> R[Result + violations back to the model]
    H2[office_convert tool] --> L[soffice outside sandbox<br/>fixed jobs, paths checked, fresh profile]
```

## Model recommendation

- Implementation: Claude Sonnet 5.5 through the `claude-code` provider (subscription, no extra API cost). This is security code: instruction-following and care matter more than speed.
- Rough size: ~1.5M input tokens, ~150k output tokens over all steps.
- Live checks: local models only (llama.cpp). No cloud provider runs in live tests.

## Steps

Each step has tests in the test file (group named in brackets).

0. **Spike: does srt work for us?** Run every bundled skill under the policy on macOS and Linux (Docker). Measure start cost. Check how the `claude-code` and `codex` providers run code.
   Status: **done** on macOS and Linux (Docker). Results in the issue comments.
   Works when: a table shows each skill pass/fail per OS, the extra paths needed, and the start cost. [T0]
1. **Clean environment.** Status: **done** (2026-12-20, `mcp/tools/shell/childEnv.js`, not committed). One shared function builds the child env. All spawn sites in `mcp/tools/shell.js` use it. `run_shell` git commands still get `GITHUB_TOKEN` the way they do today (only for git, only for github.com).
   Works when: a script that prints its env shows no `*_API_KEY`, `*_TOKEN`, `*_SECRET`; git push through `run_shell` still works. Works on all OSes, with or without the sandbox. [T1]
2. **Sandbox wrapper.** Status: **done** (2026-12-20, `mcp/tools/shell/sandbox.js`, not committed). Tested for real on macOS and on Linux (Docker, namespaces allowed); in a default container with `APERIO_SANDBOX=on` it refuses with a clear message. The config keys `APERIO_SANDBOX` (default `off` until Step 8) and `APERIO_SANDBOX_ALLOWED_DOMAINS` landed here, not in Step 8. Live bug fixed 2026-12-20: srt puts a deny that is more specific than an allow last, so the `var/` deny also hid `var/scratch` and `var/venv` when the Aperio folder was allowed; `var/` is now denied item by item around them (`carveDeny`). srt protects `.git/hooks` only under the working folder, on macOS too, so Aperio blocks hooks in every allowed folder on both systems. One module (for example `mcp/sandbox.js`) starts srt once per MCP process and wraps each spawn. The policy is built from the allowed folders before each call: reuse `refreshAllowedFoldersBeforeTools` (`mcp/allowed-folders.js`), do not copy it. Fail closed: if the sandbox should be on but cannot start, refuse and say why.
   Linux: srt does not protect `.git/hooks` and `.git/config` of repos inside an allowed folder (Step 0). Before each wrap, find `.git` folders in the allowed folders (bounded depth) and add `.git/hooks` and `.git/config` to `denyWrite` as literal paths. Aperio's own git runs use `core.hooksPath=/dev/null`.
   Works when: a script cannot read `~/x`, cannot write a git hook in any allowed folder, cannot write outside the allowed folders, cannot read `.env` even inside an allowed folder, and cannot reach a host not on the list. All bundled skills that do not need LibreOffice pass. [T2]
3. **LibreOffice tool.** Status: **done** (2026-12-20, `mcp/tools/office.js` + `mcp/tools/office/libreoffice.js`, not committed). Tested with real LibreOffice on macOS; `pdftoppm` and `thumbnail.js` (now takes a PDF) pass inside the sandbox. The six old helpers were deleted, not merged. Found: every sandboxed run prints harmless macOS violations (`sysctl-read kern.iossupportversion`, `system-info vfs.disk-space`); filter them in Step 7. Found: skill scripts need the Aperio folder readable; if the user removes it from the allowed folders, skills break in the sandbox — Step 8 must always add `skills/` and `node_modules/` read-only.
   One new MCP tool (working name `office_convert`) runs `soffice` outside the sandbox. Jobs: `to_pdf` (docx, pptx, xlsx, odt), `recalc` (xlsx), `accept_changes` (docx). Rules: input must be readable and output writable under the allowed folders (`lib/routes/paths.js`); fixed flags per job; a fresh profile per run in a temp dir (`-env:UserInstallation`); only Aperio's bundled macros; clean env; timeout; one run at a time. `soffice` leaves the `run_shell` allowlist (`mcp/tools/shell/command.js:9`). The skills (`docx`, `pdf`, `pptx`, `xlsx`) and their helpers (`office/soffice.py` in docx and xlsx, `soffice.js`, `recalc.js`, `recalc.py`, `accept_changes.py`, `thumbnail.js`) move to the tool. Merge the two `office/soffice.py` copies; do not keep a second path. Slide pictures: `to_pdf` here, then `pdftoppm` in the sandbox (passes in Step 0).
   Works when: each job works with the sandbox on; a path outside the allowed folders is refused; the model cannot pass extra flags. [T8]
4. **`git init` in Aperio.** Status: **done** (2026-12-20, `mcp/tools/shell/gitCreate.js`). `git init` and `git clone` run outside the sandbox with an allow-list of options (`init`: -q, --bare, -b/--initial-branch; `clone`: -q, -b/--branch, --depth, --single-branch, --no-tags), `--template=`, no global/system config, and no options before the subcommand. Why: srt anchors its `.git/config` + `.git/hooks` deny at the server cwd (the Aperio folder), so `git init` in the session workspace failed live, while other allowed folders had no deny for repos made later. Now macOS denies `<root>/**/.git/config` and `<root>/**/.git/hooks` in every writable folder (Linux keeps the found-repo literals; it cannot deny files that do not exist yet). Also fixed: sandboxed git gets only `user.name`/`user.email` (as `GIT_AUTHOR_*`/`GIT_COMMITTER_*`) and can read `~/.config/git/ignore`/`attributes`; `run_shell` blocked `-c` and `--exec-path` but not `--upload-pack`, `--receive-pack`, `--exec`, `--config` (a pre-existing way to run any program) — now blocked. Original text: `run_shell` sees `git init <path>` and runs it outside the sandbox: fixed args, path in the allowed folders, no template hooks. All other git commands stay in the sandbox.
   Works when: `git init` then `git add`/`commit` works through `run_shell`; a hook file cannot be written. [T9]
5. **`claude-code` provider.** Status: **done** (2026-12-20). `tools: []` turns off every SDK built-in tool (Bash, Read, Write, Edit, Glob, Grep, WebFetch, …), so the provider works only through Aperio's MCP tools (allowed folders, OS sandbox, `fetch_url` SSRF guard). The SDK `sandbox` option was not used: it covers Bash only, not Read/Write. The bridge turns a sandbox ask into plain text (this provider has no cards). Tested with the mocked SDK only — no live cloud run (local-models-only rule). Original text: Turn on the Agent SDK's own sandbox with the same policy, or turn off its built-in Bash so that it uses Aperio's tools. Pick the one that keeps the provider useful; test both.
   Works when: a `claude-code` turn cannot read `~/.ssh` or reach a host not on the list. [T10]
6. **Network ask.** Status: **done** (2026-12-20, `mcp/tools/shell/netAsk.js`), macOS and Linux. srt ask callback → MCP progress notification on the running tool call (`APERIO_NET_ASK:` message) → `sandbox_net_ask` card → `sandbox_net_answer` WS message (handled at once, not as a turn) → MCP side channel `aperio/sandboxNetworkAnswer`. The script waits; its timeout and the tool-call timeout are held while an ask is open (heartbeat every 10 s). "Always allow" adds the host to `APERIO_SANDBOX_ALLOWED_DOMAINS` (saved unless env-locked). No client listening → denied with a reason. Terminal client: no card yet, so an ask there times out to No. Original text: srt ask callback → Aperio confirm flow (`lib/security/interruptService.js`, the same flow as file writes) → user card. Allow once / always / deny. Headless or timeout → deny with a reason.
   Works when: the card appears, each answer does what it says, and the script continues without a rerun. [T3]
7. **File ask.** Status: **done on macOS** (2026-12-20). `mcp/tools/shell/sandboxAsk.js` reads the blocked file reads/writes from the macOS sandbox report, keeps the run for 5 minutes under an `sbx_` token, and the card (approved preview) offers Allow once / Add folder / No. The click goes browser → `confirm_action` (with `choice`) → server → MCP side channel `aperio/sandboxDecision` (auth token, like `takeRedactionMap`) → the run again with only those files opened (`withGrants`) or with the folder added. Never offered: secrets, `.git`, Aperio `var/`, home secret folders; "Add folder" never for home, a top folder, or a folder holding Aperio. Harmless macOS noise (`sysctl-read`, `system-info`) is dropped from what the model sees. Linux: no card yet (srt does not report the blocked path there). Original text: Read the violation, show the card, rerun on "allow once", add to the allowed list on "add folder".
   Works when: the card names the exact path, a rerun gets only that path, "add folder" updates the allowed list. [T4]
8. **Defaults and config.** Partly done 2026-12-20 (developer decision): default is `auto`; with `auto`, a sandbox that cannot start (e.g. Linux without bwrap/socat) falls back to running as before plus a log warning; `on` stays fail-closed; `skills/`, `node_modules/` and `package.json` are always readable. Done 2026-12-20 too: `APERIO_ENABLE_SHELL` is now `auto` | `on` | `off` (old 1/0 still work; `auto` = on only when the sandbox really starts, `lib/helpers/sandboxMode.js` + `shellAllowed()`); Settings → Extras shows a "Script sandbox" row (Linux: bwrap, socat, rg with the install command); k8s pod has `automountServiceAccountToken: false`. Still open: the Linux installer (the lite installer promises "no admin"; decision pending).
   Containers: `APERIO_SANDBOX=auto` turns the sandbox off in a container and uses the ask-before-run mode; the shell stays off. Add `automountServiceAccountToken: false` to the k8s pod spec.
   Works when: a fresh macOS and Linux install has the shell on and sandboxed; a container install asks before each script and has no k8s token on disk; `gen:env:check` is green. [T5]
9. **Windows.** Status: **done** (2026-12-20). Where the sandbox cannot exist (Windows, containers) and `APERIO_SANDBOX` is not `off`, `run_node_script`, `run_python_script` and an enabled `run_shell` show a "Run this script?" card (Run / No) before anything runs (`askBeforeRun()` in `lib/helpers/sandboxMode.js`, `offerRunAsk()` in `mcp/tools/shell/sandboxAsk.js`, same token flow as Step 7). Tested by simulating `win32`; not run on a real Windows machine. Original text: srt support for Windows is alpha and needs an admin setup. For now: clean env (step 1), shell stays off, scripts ask before each run. Try the srt Windows alpha in a later issue.
   Works when: on Windows, each script run shows a confirm card, and no API key reaches the child. [T6]
10. **Docs and close-out.** Status: **done** (2026-12-20): SECURITY.md, FEATURES.md, CHANGELOG.md, AGENTS.md, id/reference/mcp-tools.md, id/reference/architecture.md and the seeded memory updated; #680 closed as replaced. #647 stays open: it is about the shell switch needing a restart after a Settings change, which #690 does not fix. Original text: Update the docs below. Close #680 and #647 as replaced by this issue.
   Works when: the doc checklist in the test file is done. [T7]

UI rule: the two new cards (network ask, file ask) get a standalone HTML preview and your approval before they go into the app.

## Risks

| Risk | Mitigation |
|---|---|
| srt is a beta (0.0.x); its API can change | Pin an exact version. Keep all srt calls in one module. |
| A skill needs a path the policy blocks | Step 0 matrix finds it before the default changes. |
| Linux is missing `bwrap` / `socat` / `rg` | Fail closed with a clear message; installers add them. |
| Docker / k8s (aperio.live): bubblewrap cannot start with default container settings (Step 0) | Decided: the container is the box. Ask before each script, clean env, no k8s token. Known gap: a script can read Aperio's data inside the container. |
| `sandbox-exec` is marked deprecated by Apple | It still works and Claude Code depends on it. Watch macOS releases. |
| Start cost per command adds latency | Measure in step 0; srt starts once per process, not per call. |
| The user is away while a network ask waits | Timeout → deny with a reason. |
| Two chats share one proxy | Use srt per-command allow lists with a random id per run. |
| Node `fetch` ignores the proxy on old Node | srt sets `NODE_USE_ENV_PROXY=1`; needs Node ≥ 22.21 / 24.5. Check `engines`. |
| Code written into an allowed folder runs later outside the sandbox | Same risk as today. Note it in `SECURITY.md`. |
| LibreOffice runs outside the sandbox and opens files the model wrote | Fixed jobs only, macros off except Aperio's own, fresh profile per run, paths checked. A crafted document can still attack LibreOffice itself; note it in `SECURITY.md`. |
| `git init` outside the sandbox | Fixed args, empty template, path checked. |

## Doc updates

- `SECURITY.md` — rewrite the run_shell / script-runner section: what the sandbox blocks, what it does not, Windows status.
- `FEATURES.md`, `README.md` — shell on by default, sandboxed.
- `CHANGELOG.md` — under `## Unreleased`.
- `docs/config-reference.md`, `.env.example` — through `npm run gen:env`.
- `id/reference/mcp-tools.md`, `id/reference/architecture.md` — the sandbox module and the ask flow.
- `db/memory-seed.js:55` — the seeded memory says the shell is off by default.
