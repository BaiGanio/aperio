# CI/CD

GitHub Actions workflows in `.github/workflows/`:

## CI Workflows

- `ci.codeql.yml` — CodeQL analysis (`actions` + `javascript-typescript`). Runs on PRs to
  `master`, weekly on Sunday 08:17 UTC, or by dispatch — **there is no `push` trigger**, so
  a direct commit to `master` does not refresh its README badge. Was
  `disabled_manually` on GitHub from 2026-07-05 and **re-enabled 2026-10-22** (Aperio
  Reset S1.3): it is the proof-of-quality gate the plan keeps.
- `ci.codecov.yml` — test coverage upload + unit, integration, and E2E dashboard
  data. `coverage-tests` and `e2e-dashboard` jobs run a `pgvector/pgvector:pg17`
  service container (`APERIO_E2E_POSTGRES_URL`) so the SQLite/Postgres store
  contract suite (`tests/integration/db/contract/`) exercises its Postgres
  backend on every run.
- **Codacy and SonarQube Cloud** have no workflow. Their GitHub apps check the code by
  themselves. SonarQube uses *Automatic Analysis* (sonarcloud.io → project →
  Administration → Analysis Method). Do not add a SonarQube workflow while that is on:
  the two together fail. It shows no test coverage; Codecov does. The secrets
  `CODACY_PROJECT_TOKEN`, `SONAR_TOKEN` and `SONAR_HOST_URL` are not used.
- `ci.agent-harness.yml` — deterministic assistant-behavior harness
  (`tests/harness/`, agent-harness-epic WS0). Path-filtered to
  `lib/agent/**`, `lib/tools/**`, `lib/context/**`, `lib/providers/**`,
  `tests/harness/**` — a fast (~5 min budget, sub-second actual run), no-model,
  no-network regression gate for the agent loop. The behavior-checks dashboard
  data itself is generated unconditionally inside `ci.codecov.yml`'s
  `coverage-tests` job instead (so the Pages site stays fresh even when this
  workflow doesn't fire).
- `ci.audit.yml` — the continuous-audit gates (`audit/tests`, T1–T9 of
  `aperio-continuous-audit-tests.md`). Runs on every push to `master` and every
  pull request to it, with no path filter. The gates assert against the real
  current source (`config-contract` reads `lib/config.js`, `registry-contract`
  calls the real `mcp/tools/*.js` `register()` functions, `provider-contract`
  reads the provider loops), so a change anywhere in `lib/`, `mcp/` or `db/` can
  turn them red. It was manual from 2026-10-22 (S0.1, #569) to 2026-12-11; in
  that time two refactors (#634, #644) turned it red and nobody saw it. A red run
  does not stop a deploy or a release: those wait only for `ci.codecov.yml`. Run
  it by hand with `npm run test:audit` or `gh workflow run ci.audit.yml`. Pure,
  no model, no network, a few seconds. Kept out of `test:ci` so the audit gates
  stay out of the product coverage figure and the unit/integration dashboards.
  A second step runs `npm run test:docint`, also when the audit gates fail.
- `ci.windows-tests.yml` — all tests (`npm test`) on Windows x64 and ARM (#528). It
  starts each Sunday at 04:47 UTC, or by hand: `gh workflow run ci.windows-tests.yml`, or with
  `-f files="tests/unit/x.test.js"` for some files. ARM leaves out the
  files that need `sqlite-vec` (list in `scripts/run-tests.js`). It blocks nothing; the
  full log is kept as an artifact for 14 days.
- `ci.install-matrix.yml` — the release-facing install flows end to end: the
  one-liner installer on `ubuntu-latest` and `macos-latest`, the packaged
  Windows zip launcher flow, and opt-in extended ARM verification. The full
  Node test suite runs on `ubuntu-24.04-arm` and `macos-latest`; Windows ARM
  runs the shared PowerShell installation smoke contract instead, because the
  full suite depends on native modules and POSIX filesystem semantics that are
  not supported on `windows-11-arm`.
  Triggered by PRs touching `.github/lite/**`, `vms/**`, `server.js`, `db/**`,
  or the manifests; weekly on Sunday at 03:17 UTC (the scheduled run does only the
  full-suite jobs); or by dispatch. Both POSIX and Windows jobs drive the shared `vms/smoke` contract,
  so they stay in lockstep with the local VM executors below.
- `ci.docker-smoke.yml` — builds `docker/Dockerfile` and smokes the resulting
  local image; a second job smokes an explicit GHCR reference or digest supplied
  through the `ghcr_digest` dispatch input. PR-triggered on `docker/**`,
  `vms/docker/**`, `server.js`, `db/**`, `lib/**`, and the manifests.
- `ci.e2e-real.yml` — manual only (`workflow_dispatch`): runs
  `npm run test:e2e:real`, the real-app end-to-end suite, on `ubuntu-latest`.
- `ci.sri-pins.yml` — verifies the hand-pinned Subresource Integrity hashes in
  `public/*.html` (#466): fetches each `integrity=` asset from jsDelivr,
  recomputes the digest, and asserts one URL never carries two different hashes
  (the bootstrap-icons pin is duplicated across three pages). Path-filtered to
  `public/**.html` + `scripts/check-sri.js`, **plus a weekly cron** — a pinned
  version is supposed to be immutable, but the bytes sit on someone else's
  server and no PR would touch these paths to notice a change. The one job here
  that needs the network, which is why it is standalone: `npm run check:sri`
  exits 0 with an `UNVERIFIED` warning on a fetch failure (network error,
  timeout, 5xx) and exits 1 only on a real hash mismatch, a vanished pinned URL
  (4xx), or a cross-file conflict, so a jsDelivr outage cannot redden an
  unrelated PR. Dependency-free, so it skips `npm ci`.
- `ci.npm-audit.yml` — dependency audit. Runs `scripts/npm-audit-gate.js`
  (`npm run audit:gate`) rather than `npm audit --audit-level=high` directly, so a
  high/critical advisory with no upstream fix can be accepted explicitly with a written
  reason and a `reviewBy` date instead of leaving the check permanently red. The
  acceptance expires: once that date passes, or once the advisory stops appearing in the
  audit at all, the gate fails and names the stale entry. It also refuses to read a
  report npm could not produce — an unreachable registry makes `npm audit --json` print
  `{"error": …}` and exit zero, which would otherwise look like a clean audit.

## Local installation executors

The release-facing install flows also have local ARM64 smoke coverage:

- `npm run vmtest:linux` provisions a disposable Ubuntu 24.04 ARM64 guest with
  Vagrant + Parallels and runs the one-liner installer.
- `npm run vmtest:linux:debian` provisions Debian 12 ARM64 and runs the
  development clone/install flow.
- `npm run vmtest:windows` resets a Windows 11 ARM Parallels VM to its `clean`
  snapshot and runs the real `START.bat` flow.

These are host-driven checks rather than GitHub-hosted jobs. Each executor
invokes the shared `vms/smoke` contract, collects logs under `vms/out/`, and
destroys or restores disposable guest state in an exit trap. Full prerequisites
and one-time VM setup are documented in [`vms/README.md`](../../vms/README.md).

## CD Workflows

- `cd.release.yml` — release automation in three jobs: `version` (analyze, bump,
  changelog, tag), `package-source` (build and publish the zip), and
  `sync-release-branch` (drop `k8s/`, `tests/` and `vms/` except the three smoke
  scripts, then force-push onto `release`, the branch the one-liner installer
  clones). **Gated on tests** (see below) — it
  does not run on `push`. A `workflow_dispatch` with a `tag` input packages an
  **existing** tag instead of cutting a new one.
- `cd.gh-pages.yml` — docs site deployment
- `cd.k3s-deploy.yml` — builds the ARM64 image natively on GitHub's
  `ubuntu-24.04-arm` runner (no QEMU) and pushes it to `ghcr.io`, with a build cache
  in `aperio:buildcache`. Runs after a green `(ci) Codecov` run for a push to
  `master`, like the release gate, so a red test run never publishes `:latest`. Its
  `changes` job diffs the pushed commit against the commit in the newest image (its
  `org.opencontainers.image.revision` label) and builds only when the boot path,
  `public/**`, `skills/**`, `id/**`, `docker/**`, `k8s/**` or the manifests changed.
  A commit that is older than the image is never built. Dispatch (with a `branch` input) skips both checks. When it ends with
  success, GitHub's own webhook calls the Pi, which deploys: see
  `id/reference/aperio-live.md`.

### The release gate

`cd.release.yml` used to trigger on `push: branches: [master, beta-m*]`, which
raced `ci.codecov.yml` rather than waiting for it: a push that broke the suite
still bumped `package.json`, tagged, and published the ZIP (#455, timed fault
\#3). It now uses the same `workflow_run` shape `cd.gh-pages.yml` already used:

```yaml
on:
  workflow_run:
    workflows: ["(ci) Codecov Run tests and upload coverage"]
    types: [completed]
  workflow_dispatch:
    inputs:
      tag:          # empty → cut a new release; set → package that existing tag
        required: false
        default: ""
```

with the `version` job guarded by:

```yaml
if: >-
  github.event_name == 'workflow_dispatch' ||
  (github.event.workflow_run.event == 'push' &&
   github.event.workflow_run.head_branch == 'master' &&
   github.event.workflow_run.conclusion == 'success' &&
   !contains(github.event.workflow_run.head_commit.message, 'skip ci'))
```

Four things follow from that trigger change, and all four are load-bearing:

- **Checkout needs an explicit ref.** `workflow_run` checks out the default
  branch tip, not the commit that triggered the upstream run, so the job passes
  `ref: ${{ inputs.tag || github.event.workflow_run.head_sha || github.ref }}`.
  Without it the *Analyze commits* step reads the wrong history
  and picks the wrong bump — or no bump at all.
- **The branch name is not `github.ref_name`.** On a `workflow_run` event that
  built-in resolves to the default branch. The job resolves the real branch once
  into `env.RELEASE_BRANCH` (`workflow_run.head_branch || github.ref_name`) and
  uses it for the branch push. (The `release`-branch sync is a separate job now
  and does not read it.)
- **Loop safety comes from GitHub's own `[skip ci]`.** The bump commit is
  `chore: release vX [skip ci]`, and GitHub does not start *any* workflow for a
  push whose head commit says that — so Codecov never runs, so there is no
  `workflow_run`, so the release cannot re-trigger itself. Verified against
  history: the v0.68.0 and v0.69.0 bump commits produced zero Codecov push runs.
  The `!contains(...)` clause in the `if:` is a redundant second check on the
  same fact, not the primary mechanism. `scripts/release-bump.js` drops
  `[skip ci]` subjects a third time, so a release commit inside the analyzed
  range cannot drive the next bump either.
- **`workflow_dispatch` bypasses the gate**, deliberately, so a release can
  still be cut by hand if the gate ever misfires. With a `tag` input it does
  something different — see *Packaging an existing tag* below.

A `concurrency: { group: release }` block keeps two runs from bumping the
version at once.

**Why Codecov alone is the gate.** `ci.generated-artifacts.yml` and
`ci.sri-pins.yml` are *not* wired in, on purpose:

- Both are path-filtered, so on most commits they never run at all. A hard
  dependency on a workflow that legitimately did not run would deadlock every
  release. `workflow_run` also keys off a single upstream workflow, so a second
  gate would mean polling the Actions API for a sibling run's conclusion.
- Their substance is largely already inside `npm run test:ci`, which the Codecov
  run executes: `tests/integration/scripts/gen-env-example.test.js` (case C3)
  shells out to the real `gen-env-example.js --check`, and
  `tests/unit/security/sri-check.test.js` covers the SRI logic. The unique
  residue is the mascot-derivative check and the SRI *network* fetch — and the
  SRI workflow is fail-soft on network errors by design, which makes it a poor
  release gate regardless.

**Branches.** `beta-m*` was dropped from the trigger on 2026-08-24. Codecov only
ever ran on `master`, so a `beta-m*` push could not be gated at all; the branch
pattern had also never produced a release run in recorded history. The beta
version-numbering code inside the *Bump Version* step was unreachable after
that and was removed in S0.3 (2026-10-22); `package-source` still labels a
release "(Beta)" when the version string contains `beta`, but nothing produces
such a version any more.

### How the version is chosen

The bump comes from **every commit since the last version tag**, not from the
head commit of the push:

```bash
LAST_TAG=$(git describe --tags --abbrev=0 --match 'v*' HEAD)
git log --no-merges --pretty=%s "$LAST_TAG..HEAD" | node scripts/release-bump.js
```

`scripts/release-bump.js` is the single source of that rule and has tests in
`tests/integration/scripts/release-bump.test.js`. It emits `bump`,
`with_launchers` and `headline` to `$GITHUB_OUTPUT`, and `--notes-file` writes a
markdown bullet per counted commit.

`scripts/release-changelog.js` writes the CHANGELOG entry. The notes under
`## Unreleased` become the new version. Only when there are none, it uses the bullets
of the commits. A `**BREAKING:**` commit is always added. Each January, move the
versions of the old year to `docs/changelog/<year>.md` and link that file at the top
of `CHANGELOG.md`.

The bump rule: any `!` marker makes it `major`, otherwise any `feat:` makes it `minor`, otherwise any `fix:` makes it `patch`,
otherwise `skip`; a scope of exactly `launchers` also sets `with_launchers`.

Three details are load-bearing:

- **`--match 'v*'` is not optional.** Without it `git describe` happily returns a
  non-version tag such as `archive/pre-reset-2026-10-22`, and the commit range
  comes out wrong.
- **This replaced a `git log -1`** that read only the head commit, so a push of
  `fix: x` followed by `chore: y` saw the `chore:` and skipped the release. That
  ate the 2026-10-17 release (runs `38983863213`, `38988918842`, `39801399213`,
  all `→ bump=skip`).
- **A published release's tag can never be moved.** Before writing anything the
  job fails if `gh release view v$NEW_V` succeeds or the tag already exists, and
  it tags without `-f`. The previous `git tag -f` + `git push --force` would have
  silently repointed a published release's source snapshot.

Majors are automated: a `!` breaking marker on any type (`feat!:`, `chore(db)!:`)
makes the next release a major, and its changelog line starts with `**BREAKING:**`.
Use `!` only when users must do something themselves after the update.

### Packaging an existing tag

`workflow_dispatch` with a `tag` input (e.g. `v0.69.1`) runs the `version` job in
`mode=package`: it resolves the version from the tag and **skips every writing
step** — no bump, no changelog, no commit, no tag. `package-source` does the real
work. `sync-release-branch` runs only when the tag is the newest version. For an
older tag the `release` branch stays, and the release is not marked as "latest". This is how a tag that
exists without a release gets one:

```bash
gh workflow run cd.release.yml -f tag=v0.69.1
```

### The `release` branch sync

`sync-release-branch` runs **after** `package-source` and is marked
`continue-on-error: true`. That placement is the whole point: the sync used to be
the last step of the `version` job, and when it failed the `version` job failed,
so `package-source` (`needs: version`) was skipped — the tag existed with no
release and no zip. Runs `32414251219` (v0.69.0) and `32934315335` (v0.69.1) both
died exactly there with `! [rejected] HEAD -> release (non-fast-forward)`, and
that is why nothing shipped between v0.68.0 and v0.69.2.

It pushes with `--force`, and both halves of that are deliberate:

- `release` sat on the v0.68.0 commit, which has **no merge base at all** with
  master after the history rewrite, so an ordinary push to it is rejected
  forever.
- Forcing is safe because `.github/lite/install.sh` updates an existing install
  with `git reset --hard FETCH_HEAD`, never `git pull`.

The `master-rules` ruleset is **not** involved, although it looks like a suspect:
it targets `~DEFAULT_BRANCH` only, never `release`, and grants the admin role
`bypass_mode: always`. Both failing logs show the master push succeeding.

**Editing caveat.** `workflow_run` always uses the copy of the workflow file on
the **default branch**. Changes to `cd.release.yml` take effect only once merged
to `master` — they cannot be tested from a branch. A `workflow_dispatch` run,
including the `tag` path, uses the file at the ref you dispatch.

## Bot Workflows

- `bot.nuke.yml` — dispatch-only blocklist enforcement over users and/or orgs,
  dry-run by default. Reads `.github/scripts/nuke.cjs` and
  `.github/data/blocklist.json`, both shared with the parked `ci.pr-guard.yml`, so this
  dispatch is the only live path to that code.
- `bot.pin-shas-to-actions.yml` — pins third-party action references to commit
  SHAs on any PR touching `.github/workflows/**`

## Community Workflows

None active. The gamification program is retired — see *Parked workflows*.

## Sync Workflows

- `sync.milestone-dates.yml` — mirrors milestone dates onto the date fields of
  every issue in project #18 on milestone create/edit and issue
  milestone/demilestone events

## Disabled on GitHub

A workflow can be switched off in the Actions UI without any change to the file. The file
then looks live but never fires, and `grep` cannot tell you so. Check with:

```sh
gh api repos/BaiGanio/aperio/actions/workflows --paginate \
  -q '.workflows[]|"\(.state)\t\(.path)"' | sort
```

As of 2026-12-09, every file in `.github/workflows/*.yml` is `active`. The ones that were
`disabled_manually` now sit in `.github/workflows/dropped/`.

## Parked workflows

Retired workflows live in `.github/workflows/dropped/`. GitHub Actions scans only
`.github/workflows/*.yml`, never a subdirectory, so nothing in there can run. They are kept
for reference, not deleted — the work behind them stays recoverable and reviewable.

- `cd.aperio-lite-launchers.yml` — superseded; `cd.release.yml` builds `launchers/` itself
- `sync.leaderboard-to-wiki.yml` — mirrored `.github/LEADERBOARD.md` to the wiki

**Parked 2026-12-09 (workflow audit) — idle or switched off.** `ci.lite-smoke.yml`,
`ci.pr-guard.yml` and `ci.pr-lint-feedback.yml` were `disabled_manually` on GitHub. Their
`on:` blocks are unchanged, so moving a file back up turns it on again at once.

- `ci.lite-smoke.yml` — lite install-path boot gate. On push/PR touching the boot path
  (`server.js`, `bootstrap.js`, `lib/**`, `db/**`, `mcp/**`) or `.github/lite/**`, it
  syntax-checked the launchers and booted `node server.js` headless on Linux, macOS and
  Windows, then asserted `/api/bootstrap/state` answers. `tests/integration/vms/` still
  reads the file in `dropped/`, so it keeps its shape.
- `ci.pr-guard.yml` / `ci.pr-lint-feedback.yml` — PR validation for outside contributors.
  `ci.pr-guard.yml` was the only reader of `.github/scripts/nuke.cjs` and
  `.github/data/blocklist.json` besides the dispatch-only `bot.nuke.yml`.

**Retired 2026-12-09 (#639) — the `dev` branch.** `sync.update-dev-branch.yml` copied a
file allowlist of `master` to `dev` after each release; it was parked, so `dev` went stale
and could not start. Both are deleted. Developers clone `master`; installs use `release`.

**Parked 2026-10-22 (Aperio Reset S1.2) — the bot/gamification program.** Each of these
also had its `on:` block stripped down to `workflow_dispatch:` so it cannot fire even if
the file is moved back up by accident. The original triggers are recoverable from the tag
`archive/pre-reset-2026-10-22`.

- `bot.issue-claim-guard.yml` — handled `/claim` comments (and `Yes` confirmations) on
  issues, skipping anything labelled `status: cooldown`
- `bot.issue-moderation.yml` — labelled, locked and milestoned newly opened issues, and
  reacted to label removal
- `bot.stale-claims.yml` — ran daily at midnight UTC and released claims that went stale
- `community.contributor-agreement.yml` — watched issue comments for "I agree" and recorded
  the contributor agreement
- `community.update-leaderboard.yml` — awarded XP when a PR was merged by a non-bot author;
  was dispatchable with a `pr_number` to award retroactively

Their data files are kept too, now unread by any active workflow:
`.github/data/seniority-tiers.json` (claim-guard tiers) and `.github/LEADERBOARD.md` (the
standings the leaderboard job wrote). The XP, `robin-hood` and `status: claimed` labels are
**deliberately not deleted** — they are still attached to 65 closed issues, and deleting a
label strips it from that history irreversibly.
