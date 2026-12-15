# Install skills from the net (#668)

## Objective
Let the developer add a skill from a GitHub URL or a local folder with one command or one button, after a review step, so the many `SKILL.md` skills on the net work in Aperio without hand-copying and without trusting stranger text blindly.

## What the code does today (read 2026-12-15)
- Skills load from `skills/` (bundled) and `var/skills/` (user overlay). The overlay wins on a name clash. `lib/agent/index.js:186`, `lib/workers/skills/loader.js:173`.
- `findSkillFiles` finds `SKILL.md` at any depth, so a copied folder already works after a restart.
- `createSkillAdmin` (`lib/agent/skill-admin.js`) writes overlay skills and calls `reloadSkills()`; no restart needed. Overlay path safety: `isValidSkillSlug` / `overlaySkillPath` in `lib/workers/skills/overlay.js`.
- HTTP skill routes live in `lib/routes/api-meta.js:85-161`. UI: `public/scripts/skills-panel.js`.
- `parseFrontmatter` is a small home-made parser: flat keys, one nested block, `>` folds. It does **not** read `|` blocks, lists, or quoted multi-line strings.
- `isScriptPathAllowed` (`lib/routes/paths.js:232`) lets a script run when it is in a write folder, or when it is readable and under bundled `skills/`. A script under `var/skills/` runs only if `var/` is in the allowed folders.
- `jszip` is already a dependency. `lib/helpers/ssrfGuard.js` exists for outbound fetches.
- Many net skills name Claude Code tools (`Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`). Aperio names differ (`run_shell`, `read_file`, `write_file`, `edit_file`, `grep_files`).

## Diagram
```mermaid
graph TD
  U[Developer: terminal 'skill add' or Skills panel button] --> R[POST /skill/install/preview]
  R --> S[source.js: parse source, resolve ref to commit SHA]
  S -->|github| F[ssrfGuard fetch zip at SHA]
  S -->|local folder| C[copy folder]
  F --> X[jszip extract subtree with limits]
  C --> X
  X --> ST[(var/skills/.staging/id)]
  ST --> I[inspect: name, description, files, scripts, warnings]
  I --> U
  U -->|approve| A[POST /skill/install]
  A --> M[move to var/skills/name]
  M --> L[(var/skills/.installed.json: source, SHA, file hashes)]
  M --> RL[reloadSkills]
  L --> P[isScriptPathAllowed: installed script runs only if its hash is approved]
  RL --> LS[load_skill: adds tool-name hint for installed skills]
```

## Decisions (developer picks before work starts)
- **D1 — scripts of installed skills.** (a) Install text only; scripts never run. (b) Scripts run only if their sha256 matches the approved hash in the lock file; this touches `lib/routes/paths.js` (No-Touch Zone). **Recommend (b)**: the useful net skills (pdf, docx, xlsx) ship scripts; a hash gate keeps the "approve what you saw" promise.
- **D2 — sources in v1.** GitHub URLs (`https://github.com/o/r/tree/<ref>/<path>`, `o/r[/path][@ref]`) and local folders. Other hosts later.
- **D3 — who may install.** Admin only. Off on public deploys (aperio.live) through a config key `APERIO_SKILL_INSTALL` (default `on` locally, `off` in the public profile).

## Model recommendation
- **Recommended:** Claude Opus 5.5 through the `claude-code` provider (subscription, no per-token bill). Rationale: step 5 is a path-security change in a No-Touch Zone and step 2 parses untrusted archives; precision beats cost here.
- **Estimate:** ~2M input / ~80k output tokens across all steps.
- **Cheaper split (optional):** steps 1, 6 and 9 are small and well-tested; a local model (gemma-4-E4B / Ornith-1.0-9B) can do them.

## Steps
Each step's tests: `trash/plans/skill-install/skill-install-tests.md` (group in brackets). Red first, then green.

1. **Parser grows up** [T1]. Teach `parseFrontmatter` `|` blocks, quoted strings, and `- item` lists; keep unknown keys (`allowed-tools`, `license`). Works when every `SKILL.md` fixture from github.com/anthropics/skills parses with its full description, and all bundled skills parse exactly as before.
2. **Fetch into staging** [T2]. New `lib/workers/skills/source.js`: parse the source, resolve the ref to a commit SHA (GitHub API), download the zip at that SHA through `ssrfGuard`, extract only the target subtree with `jszip` into `var/skills/.staging/<id>/`. Limits (config keys): max 5 MB, max 200 files, no symlinks, no `..` or absolute entries, must contain one `SKILL.md` with a valid slug `name`. Works when a real GitHub skill lands in staging and every bad archive in the fixtures is refused with a clear code.
3. **Inspect** [T3]. `inspectStagedSkill(dir)` returns name, description, file list with sizes, scripts (`.js`, `.py`, `.sh`, plus `node`/`python` calls in the text), and warnings: name clash with a bundled skill, Claude-only tool names, parse problems, `load: always` asked. Writes nothing. Works when the report matches the fixture expectations.
4. **Install / remove** [T4]. Move staging to `var/skills/<name>/`, write `var/skills/.installed.json` (source, SHA, sha256 per file, installedAt, approved scripts), call `reloadSkills()`. Refuse to overwrite an existing skill unless `update`. Remove = `deleteOverlaySkill` + lock entry. Reuse `isValidSkillSlug` / `overlaySkillPath`; no second path guard. Stale staging dirs are deleted after 1 hour and on boot. Works when the skill shows in `/skills` and `load_skill` returns it with no restart.
5. **Script gate (D1 b)** [T5]. `isScriptPathAllowed` also allows a file under `var/skills/<name>/` when its real path is inside that dir and its sha256 equals the approved hash. Edited or new files there are refused. Works when path tests pass and the manual `..`, symlink and absolute-path checks are refused.
6. **Tool-name hint** [T6]. For skills from the lock file, `load_skill` adds one short line mapping the Claude tool names it found to Aperio names. Skill text is never rewritten. Works when an installed skill naming `Bash` gets the hint and bundled skills get nothing.
7. **Surfaces** [T7]. Routes `POST /skill/install/preview`, `POST /skill/install`, `POST /skill/update`, `DELETE /skill/installed` in `api-meta.js`, admin-only, gated by `APERIO_SKILL_INSTALL`. Terminal: `skill add <src>`, `skill update <name>`, `skill remove <name>`, `skill installed`. Add the WS schema entries if the terminal goes over WS. Works when the flow runs end-to-end from the terminal on an isolated server.
8. **UI** [T8]. "Add skill" in the Skills panel: source box → review card (description, files, scripts, warnings) → Approve. **Standalone HTML preview first, developer approval, then integrate.** Works when the approved design installs a skill in the browser test.
9. **Update** [T9]. `skill update <name>`: fetch the new SHA, show a file diff and the new or changed scripts, re-approve, then swap. Works when an unchanged SHA is a no-op and a changed script needs approval again.
10. **Live check** [T10]. Isolated run (scratch `SQLITE_PATH`, non-default `PORT`, torn down): install one real GitHub skill, ask a local llama.cpp model to use it, remove it. No cloud providers.

## Risks
| Risk | Mitigation |
|---|---|
| Prompt injection in skill text | Review step shows the full text; nothing goes live before Approve; `load: always` from a net skill is downgraded to `on-demand` unless the developer sets it in the panel. |
| Script runs code on the host | D1 hash gate; scripts listed in the review; edited files stop running. |
| Zip slip, symlinks, huge archives | Extract by allow-list: regular files only, normalized relative paths, size and count caps (T2 fixtures). |
| Shadowing a bundled skill by accident | Name clash is a warning and needs an explicit "replace" choice. |
| Ref moves under us (branch) | Install pins the commit SHA; the lock file records it. |
| GitHub API rate limit (60/h unauthenticated) | One API call per install; clear error with retry advice. |
| Public deploy abuse | Admin-only routes; `APERIO_SKILL_INSTALL=off` in the public profile. |
| Parser change breaks a bundled skill | T1 pins every bundled skill's parsed output before the change. |
| Read-only container root FS | Everything writes under `var/`, which is writable in Docker and k8s. |

## Doc updates
- `id/reference/skills.md` — install, update, remove, lock file, script gate.
- `FEATURES.md`, `README.md` (short line), `CHANGELOG.md` under Unreleased.
- `SECURITY.md` — trust model for installed skills.
- `docs/config-reference.md` + `.env.example` via `npm run gen:env` (new keys).
- `id/capabilities.md` — the agent can tell the user skills can be installed.
- Run the `sync-documentation` skill at the end.
