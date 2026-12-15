# Tests — skill install (#668)

## Coverage map
| Plan step | Test group | Coverage |
|---|---|---|
| 1 | T1 unit `tests/unit/skills/frontmatter.test.js` | `|` blocks, quotes, lists, unknown keys, bundled skills unchanged |
| 2 | T2 unit `tests/unit/skills/source.test.js` | source parsing, SHA pin, archive limits |
| 3 | T3 unit `tests/unit/skills/inspect.test.js` | report fields and warnings |
| 4 | T4 integration `tests/integration/skills/install.test.js` | install, remove, reload, lock file, staging cleanup |
| 5 | T5 unit `tests/unit/routes/paths.test.js` + manual | hash gate, traversal, symlink |
| 6 | T6 unit `tests/unit/agent/load-skill.test.js` | tool-name hint |
| 7 | T7 integration `tests/integration/routes/skill-install-routes.test.js` + terminal | routes, auth, config gate, terminal commands |
| 8 | T8 browser test | Add-skill flow |
| 9 | T9 integration | update diff and re-approval |
| 10 | T10 live, local model only | end-to-end |

## Test cases

### T1 — frontmatter
- **pin bundled skills**: snapshot `parseFrontmatter` of every `skills/*/SKILL.md` before the change; after it, output is deep-equal.
- **pipe block**: `description: |\n  line one\n  line two` → `"line one\nline two"`.
- **quoted**: `description: "a: b"` → `a: b`; single quotes too.
- **list**: `allowed-tools:\n  - Bash\n  - Read` → `["Bash","Read"]`.
- **anthropics fixtures**: 5 real `SKILL.md` files copied into `tests/fixtures/skills-net/`; each parses with non-empty name and the full description.
- **edge**: no closing `---` → `{}`; CRLF line ends; `---` inside the body does not end the header early.

### T2 — source and staging
- **parse source**: `https://github.com/o/r/tree/main/skills/pdf`, `o/r/skills/pdf@v1`, `o/r`, `./local/dir` → correct `{kind, owner, repo, ref, path}`.
- **reject**: `http://` (not https), non-github host, `file://`, URL with credentials.
- **SHA pin**: mocked API returns SHA → zip URL uses the SHA, not the branch.
- **zip slip**: entry `../../evil.js` → `E_UNSAFE_PATH`, nothing written.
- **absolute entry**: `/etc/x` → refused.
- **symlink entry** → refused.
- **size cap**: 6 MB archive → `E_TOO_BIG`; **count cap**: 201 files → `E_TOO_MANY`.
- **no SKILL.md** → `E_NO_SKILL`; **two SKILL.md in subtree** → `E_AMBIGUOUS`.
- **bad slug name** (`Evil/../x`) → `E_BAD_NAME`.
- **ssrfGuard used**: fetch goes through the guard (spy).
- **edge**: subtree path that does not exist in the zip → `E_NOT_FOUND`.

### T3 — inspect
- report has name, description, files with sizes, scripts list.
- `.py` file and a `python scripts/x.py` mention both listed.
- name equal to a bundled skill → warning `shadows-bundled`.
- body naming `Bash` and `Read` → warning `claude-tool-names` with both.
- `load: always` → warning `load-always`.
- inspect writes nothing (directory mtime unchanged outside staging).

### T4 — install / remove
- after install, `GET /skills` lists it; `load_skill` returns its text; no restart.
- lock file has source, SHA, sha256 of each file, approved scripts.
- `load: always` from source is stored as `on-demand`.
- second install of same name without update → `E_EXISTS`, files unchanged.
- remove deletes dir and lock entry; skill gone from index.
- removing a bundled skill name through this route → refused.
- staging dir older than 1 hour is deleted; boot deletes all staging.
- **edge**: crash between move and lock write → on boot, a dir with no lock entry is reported, not treated as approved.

### T5 — script gate
- approved script, unchanged → allowed.
- same script, one byte changed → refused.
- new file added to the skill dir → refused.
- `var/skills/a/../b/x.js` → refused.
- symlink in `var/skills/a/` pointing to `/tmp/x.js` → refused.
- absolute path to an approved file but through a symlinked parent → decision by real path.
- bundled `skills/` behaviour unchanged (existing path tests green).
- **manual**: run the three traversal cases with `run_node_script` on an isolated server.

### T6 — tool-name hint
- installed skill with `Bash` → result starts with one hint line `Bash → run_shell`.
- bundled skill → no hint.
- installed skill with no Claude names → no hint.

### T7 — routes and terminal
- non-admin → 403 on all four routes.
- `APERIO_SKILL_INSTALL=off` → 404/403 and terminal says it is off.
- preview then install with a changed staging id → refused.
- terminal `skill add`, `skill installed`, `skill remove` print the expected lines.
- `tests/integration/terminal/protocol-parity.test.js` green.

### T8 — UI
- approved preview design only.
- browser test: paste source → review card shows scripts and warnings → Approve → skill in list.
- Cancel leaves no skill and staging is removed.

### T9 — update
- same SHA → "up to date", no file change.
- new SHA, text only changed → diff shown, approve swaps.
- new SHA with changed script → script listed as changed, gate refuses it until approved.

### T10 — live
- isolated: scratch `SQLITE_PATH`, non-default `PORT`, teardown, no stray state.
- install one skill from github.com/anthropics/skills; local llama.cpp model asked a matching task calls `load_skill` on it; remove it.
- no cloud providers.

## Execution order
T1 → T2 → T3 → T4 → T5 → T6 → T7 → T9 → T8 → T10. T5 depends on T4's lock file. T8 waits for the preview approval.

## Required setup
- Fixtures: `tests/fixtures/skills-net/` (real SKILL.md copies, with license note), crafted zips for T2 (built in the test with `jszip`).
- Mock GitHub API and zip download (no network in unit/integration tests).
- New config keys added through `lib/config.js` + `npm run gen:env`.
