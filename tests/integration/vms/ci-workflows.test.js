import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");

test("lite smoke covers five supported hosted OS/architecture runners", async () => {
  const workflow = await readFile(resolve(ROOT, ".github/workflows/dropped/ci.lite-smoke.yml"), "utf8");
  assert.match(workflow, /fail-fast:\s*false/);
  for (const runner of ["ubuntu-latest", "ubuntu-24.04-arm", "macos-latest", "windows-latest", "windows-11-arm"]) {
    assert.match(workflow, new RegExp(`os: ${RegExp.escape(runner)}`));
  }
  assert.match(workflow, /timeout-minutes:\s*15/);
  assert.match(workflow, /RUNNER_ARCH/);
  assert.match(workflow, /test "\$RUNNER_ARCH" = ARM64/);
});

test("audit gates run on every push and pull request to master, with no path filter", async () => {
  const workflow = await readFile(resolve(ROOT, ".github/workflows/ci.audit.yml"), "utf8");
  assert.match(workflow, /^  push:\n    branches: \[master\]\n  pull_request:\n    branches: \[master\]\n\npermissions:/m);
  assert.match(workflow, /run: npm run test:audit/);
});

test("every test folder of npm test also runs on each push to master", async () => {
  const { scripts } = JSON.parse(await readFile(resolve(ROOT, "package.json"), "utf8"));
  const roots = (command) => command.match(/(?:tests|audit)\/[\w-]+(?=\s|$)/g) ?? [];
  const expand = (command) => [
    ...roots(command),
    ...[...command.matchAll(/npm run ([\w:-]+)/g)].flatMap(([, name]) => expand(scripts[name] ?? "")),
  ];
  const workflows = await Promise.all(["ci.codecov.yml", "ci.audit.yml"].map(async (name) => {
    const workflow = await readFile(resolve(ROOT, ".github/workflows", name), "utf8");
    assert.match(workflow, /^  push:\n    branches: \[ ?"?master"? ?\]/m, name);
    return [...workflow.matchAll(/^\s+run: (.+)$/gm)].flatMap(([, command]) => expand(command));
  }));
  const onPush = new Set(workflows.flat());
  assert.ok(roots(scripts.test).length >= 6);
  assert.deepEqual(roots(scripts.test).filter((root) => !onPush.has(root)), []);
});

test("a push starts workflows only on master, never on the release branch", async () => {
  const directory = resolve(ROOT, ".github/workflows");
  const files = (await readdir(directory)).filter((name) => name.endsWith(".yml"));
  const anyBranch = [];
  for (const name of files) {
    const workflow = await readFile(resolve(directory, name), "utf8");
    if (/^  push:/m.test(workflow) && !/^  push:\n    branches: \[ ?"?master"? ?\]/m.test(workflow)) anyBranch.push(name);
  }
  assert.deepEqual(anyBranch, []);
});

test("SonarQube analyses the tested commit with the coverage of the same run", async () => {
  const read = (name) => readFile(resolve(ROOT, ".github/workflows", name), "utf8");
  const [sonar, codecov] = await Promise.all([read("ci.sonarqube.yml"), read("ci.codecov.yml")]);
  const [, upstream] = sonar.match(/workflows: \["([^"]+)"\]/);
  assert.ok(codecov.startsWith(`name: ${upstream}\n`));
  assert.match(sonar, /ref: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
  assert.match(sonar, /run-id: \$\{\{ github\.event\.workflow_run\.id \}\}/);
  for (const workflow of [sonar, codecov]) assert.match(workflow, /name: lcov-report/);
});

test("install matrix exercises local installer, update path, uninstall, and smoke", async () => {
  const workflow = await readFile(resolve(ROOT, ".github/workflows/ci.install-matrix.yml"), "utf8");
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /file:\/\/\$GITHUB_WORKSPACE/);
  assert.match(workflow, /git branch --force/);
  assert.match(workflow, /bash \.github\/lite\/install\.sh <\/dev\/null/);
  assert.match(workflow, /APERIO_INSTALL_NO_START=1/);
  assert.match(workflow, /vmtest-sentinel/);
  assert.match(workflow, /uninstall\.sh/);
  // uninstall.sh deliberately leaves the container folder in place, so the
  // workflow must assert on the pieces it actually removes, not the folder.
  assert.match(workflow, /test ! -e "\$install_dir\/node_modules"/);
  assert.match(workflow, /test ! -e "\$install_dir\/var"/);
  assert.match(workflow, /test ! -e "\$install_dir\/\.sqlite"/);
  assert.match(workflow, /vms\/smoke\.sh/);
});

test("install matrix packages the Windows launcher and runs PowerShell smoke", async () => {
  const workflow = await readFile(resolve(ROOT, ".github/workflows/ci.install-matrix.yml"), "utf8");
  assert.match(workflow, /git archive --format=tar/);
  assert.match(workflow, /Compress-Archive/);
  assert.match(workflow, /Expand-Archive/);
  assert.match(workflow, /START\.bat/);
  assert.match(workflow, /taskkill\.exe .*\/T \/F/);
  assert.match(workflow, /vms\/smoke\.ps1/);
  // node_modules/ appears near-instantly but npm populates it over several
  // seconds; the wait must key off npm's own last-write marker, not the
  // directory's mere existence, or smoke.ps1 can run against a half-installed tree.
  assert.match(workflow, /node_modules\/\.package-lock\.json/);
});

test("nightly full suite uses supported ARM runners and Windows ARM runs its installation contract", async () => {
  const workflow = await readFile(resolve(ROOT, ".github/workflows/ci.install-matrix.yml"), "utf8");
  assert.match(workflow, /ubuntu-24\.04-arm/);
  assert.match(workflow, /windows-11-arm/);
  assert.match(workflow, /full-suite-arm/);
  assert.match(workflow, /windows-arm-smoke/);
  assert.match(workflow, /os: \[ubuntu-24\.04-arm, macos-latest\]/);
  assert.match(workflow, /npm run test:ci/);
  assert.match(workflow, /name: Run full test suite\s+shell: bash\s+run: npm run test:ci/);
  assert.match(workflow, /name: Run Windows ARM installation smoke contract\s+shell: pwsh\s+run: \.\\vms\\smoke\.ps1 \./);
});

test("Codecov refreshes complete coverage and test dashboards", async () => {
  const coverageWorkflow = await readFile(resolve(ROOT, ".github/workflows/ci.codecov.yml"), "utf8");
  const e2eWorkflow = await readFile(resolve(ROOT, ".github/workflows/ci.e2e-real.yml"), "utf8");
  const pkg = JSON.parse(await readFile(resolve(ROOT, "package.json"), "utf8"));

  assert.match(coverageWorkflow, /^  coverage-tests:/m);
  assert.match(coverageWorkflow, /npm run test:ci/);
  assert.match(coverageWorkflow, /npm run coverage:dashboard/);
  assert.match(coverageWorkflow, /npm run unit:dashboard/);
  assert.match(coverageWorkflow, /npm run integration:dashboard/);
  assert.match(coverageWorkflow, /^  e2e-dashboard:/m);
  assert.match(coverageWorkflow, /npm run test:e2e:ci:dashboard/);
  assert.match(coverageWorkflow, /^  browser-dashboard:/m);
  assert.match(coverageWorkflow, /npm run test:browser/);
  assert.match(coverageWorkflow, /npm run browser:dashboard/);
  assert.match(coverageWorkflow, /continue-on-error:\s*true/);
  assert.match(coverageWorkflow, /needs: \[coverage-tests, e2e-dashboard, browser-dashboard\]/);
  assert.match(e2eWorkflow, /^  workflow_dispatch:\s*$/m);
  assert.doesNotMatch(e2eWorkflow, /^  (push|pull_request|schedule):/m);
  assert.match(e2eWorkflow, /npm run test:e2e:real/);
  assert.match(e2eWorkflow, /timeout-minutes:\s*10/);

  // Scripts resolve test files via scripts/run-tests.js (cross-platform JS
  // directory walk), not a bash `$(find ... -name '*.test.js')` glob — that
  // syntax silently resolved to zero files under npm's default Windows
  // script-shell (cmd.exe), so CI reported a green run for zero tests
  // executed (see A2D.md "CI / testing", 2026-08-14, fixed 2026-08-16).
  assert.match(pkg.scripts["test:ci"], /--reporter=lcov/);
  assert.match(pkg.scripts["test:ci"], /run-tests\.js/);
  assert.match(pkg.scripts["test:ci"], /tests\/unit tests\/integration/);
  assert.match(pkg.scripts["test:ci"], /ci-json\.js/);
  assert.match(pkg.scripts["test:ci"], /tests\/results\/test-results\.json/);
  assert.doesNotMatch(pkg.scripts["test:ci"], /unit-json\.js|integration-json\.js/);
  assert.match(pkg.scripts["test:unit:ci"], /run-tests\.js.*tests\/unit$/);
  assert.match(pkg.scripts["test:integration:ci"], /run-tests\.js.*tests\/integration$/);
  assert.match(pkg.scripts["test:e2e:ci"], /run-tests\.js.*tests\/e2e$/);
  assert.doesNotMatch(pkg.scripts["test:e2e:ci"], /real-app/);
  assert.match(pkg.scripts["test:e2e:ci"], /tests\/results\/e2e-results\.json/);
  assert.match(pkg.scripts["test:unit:ci"], /tests\/results\/unit-results\.json/);
  assert.match(pkg.scripts["test:integration:ci"], /tests\/results\/integration-results\.json/);
  assert.equal(pkg.scripts["test:ci:unit"], "npm run test:unit:ci");
  assert.equal(pkg.scripts["test:ci:integration"], "npm run test:integration:ci");
  assert.equal(pkg.scripts["test:unit:dashboard"], "npm run test:unit:ci:dashboard");
  assert.equal(pkg.scripts["test:e2e:dashboard"], "npm run test:e2e:ci:dashboard");
  assert.equal(pkg.scripts["test:browser:dashboard"], "npm run test:browser:ci:dashboard");
  assert.match(pkg.scripts["test:e2e:real"], /--concurrency=2/);
});
