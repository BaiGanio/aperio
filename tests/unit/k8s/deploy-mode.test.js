import "#require-box";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const k8s = resolve(dirname(fileURLToPath(import.meta.url)), "../../../k8s");
const skip = process.platform === "win32";

const FAKE_KUBECTL = `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *"get configmap aperio-mode"*) printf '%s' "$FAKE_SAVED_MODE" ;;
  *"jsonpath={.data.postgres-password}"*) printf 'c2FmZQ==' ;;
  *"exec postgres-0"*) exit "$FAKE_POSTGRES_16" ;;
  *"aperio.yaml") echo "deployment.apps/aperio $FAKE_DEPLOYMENT" ;;
esac
`;

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "aperio-k8s-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function deploy(t, { args = [], savedMode = "", deployment = "configured", postgres16 = false } = {}) {
  const dir = scratch(t);
  const kubectl = join(dir, "kubectl");
  const log = join(dir, "log");
  writeFileSync(kubectl, FAKE_KUBECTL);
  chmodSync(kubectl, 0o755);
  const run = spawnSync("bash", [join(k8s, "deploy.sh"), ...args], {
    encoding: "utf8",
    env: { ...process.env, KUBECTL: kubectl, FAKE_LOG: log, FAKE_SAVED_MODE: savedMode, FAKE_DEPLOYMENT: deployment, FAKE_POSTGRES_16: postgres16 ? "0" : "1" },
  });
  return { status: run.status, stderr: run.stderr, calls: existsSync(log) ? readFileSync(log, "utf8") : "" };
}

function identity(t) {
  const dir = scratch(t);
  const source = join(dir, "source");
  const varDir = join(dir, "var");
  mkdirSync(source);
  const live = join(varDir, "id", "whoami.md");
  return {
    live,
    ship: (text) => writeFileSync(join(source, "whoami.md"), text),
    edit: (text) => writeFileSync(live, text),
    read: () => (existsSync(live) ? readFileSync(live, "utf8") : null),
    start: (provider) => {
      const run = spawnSync("sh", [join(k8s, "seed-identity.sh"), source, varDir], {
        encoding: "utf8",
        env: { ...process.env, AI_PROVIDER: provider },
      });
      assert.equal(run.status, 0, run.stderr);
    },
  };
}

const modeData = (mode) => {
  const body = readFileSync(join(k8s, `mode-${mode}.yaml`), "utf8").split("\ndata:\n")[1];
  return Object.fromEntries([...body.matchAll(/^  (\w+): "(.*)"$/gm)].map(([, key, value]) => [key, value]));
};

for (const mode of ["local", "cloud"]) {
  test(`deploy.sh ${mode} applies only the ${mode} settings`, { skip }, (t) => {
    const { status, stderr, calls } = deploy(t, { args: [mode] });
    assert.equal(status, 0, stderr);
    assert.match(calls, new RegExp(`mode-${mode}\\.yaml`));
    assert.doesNotMatch(calls, new RegExp(`mode-${mode === "local" ? "cloud" : "local"}\\.yaml`));
  });
}

test("deploy.sh without a mode keeps the saved mode", { skip }, (t) => {
  assert.match(deploy(t, { savedMode: "local" }).calls, /mode-local\.yaml/);
});

test("deploy.sh without a mode or a saved mode uses the cloud", { skip }, (t) => {
  assert.match(deploy(t).calls, /mode-cloud\.yaml/);
});

test("deploy.sh refuses an unknown mode before it changes anything", { skip }, (t) => {
  const { status, calls } = deploy(t, { args: ["lokal"] });
  assert.equal(status, 1);
  assert.equal(calls, "");
});

test("deploy.sh changes nothing while the data is still in Postgres 16", { skip }, (t) => {
  const { status, stderr, calls } = deploy(t, { postgres16: true });
  assert.equal(status, 1);
  assert.match(stderr, /Move the data first/);
  assert.doesNotMatch(calls, /apply/);
});

test("deploy.sh restarts Aperio only when the Deployment file did not change", { skip }, (t) => {
  assert.match(deploy(t, { deployment: "unchanged" }).calls, /rollout restart deploy\/aperio/);
  assert.doesNotMatch(deploy(t, { deployment: "configured" }).calls, /rollout restart/);
});

test("both modes set the same keys, so a switch leaves nothing behind", () => {
  assert.deepEqual(Object.keys(modeData("local")), Object.keys(modeData("cloud")));
  assert.equal(modeData("local").AI_PROVIDER, "llamacpp");
  assert.equal(modeData("cloud").AI_PROVIDER, "deepseek");
});

test("Aperio sees one Pi folder at the same path and cannot change it", () => {
  const manifest = readFileSync(join(k8s, "aperio.yaml"), "utf8");
  const hostPath = manifest.match(/- name: documents\n\s+hostPath:\n\s+path: (\S+)/)[1];
  const mount = manifest.match(/- name: documents\n\s+mountPath: (\S+)\n\s+readOnly: true/);
  const allowed = manifest.match(/- name: APERIO_ALLOWED_PATHS\n\s+value: "(.*)"/)[1];
  assert.equal(mount[1], hostPath);
  assert.ok(allowed.split(",").includes(hostPath));
});

test("local uses the short identity and cloud removes it again", { skip }, (t) => {
  const id = identity(t);
  id.ship("short");
  id.start("llamacpp");
  assert.equal(id.read(), "short");
  id.start("deepseek");
  assert.equal(id.read(), null);
});

test("local takes a newer short identity", { skip }, (t) => {
  const id = identity(t);
  id.ship("short");
  id.start("llamacpp");
  id.ship("shorter");
  id.start("llamacpp");
  assert.equal(id.read(), "shorter");
});

test("cloud removes an old short identity after the shipped one changed", { skip }, (t) => {
  const id = identity(t);
  id.ship("short");
  id.start("llamacpp");
  id.ship("shorter");
  id.start("deepseek");
  assert.equal(id.read(), null);
});

test("an identity edited in the app survives both modes", { skip }, (t) => {
  const id = identity(t);
  id.ship("short");
  id.start("llamacpp");
  id.edit("mine");
  id.start("llamacpp");
  id.start("deepseek");
  assert.equal(id.read(), "mine");
});
