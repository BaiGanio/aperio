import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dirname, "../../../.github/lite/uninstall.sh");
const SERVER = "4001";
const BROWSER = "4002";

function uninstall(t, { stubborn = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "aperio-uninstall-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = join(dir, "calls.txt");
  writeFileSync(calls, "");
  copyFileSync(SCRIPT, join(dir, "uninstall.sh"));
  mkdirSync(join(dir, "node_modules"));
  const fakes = `
    dead=""
    lsof() { case "$*" in *LISTEN*) echo ${SERVER} ;; *) echo ${SERVER}; echo ${BROWSER} ;; esac; }
    kill() {
      echo "kill $*" >> "${calls}"
      case "$1" in
        -0) [ -z "$dead" ] ;;
        -9) dead=1 ;;
        *) ${stubborn ? ":" : "dead=1"} ;;
      esac
    }
    xargs() { read -r first; echo "xargs $* $first" >> "${calls}"; while read -r more; do echo "xargs $* $more" >> "${calls}"; done; }
    pkill() { return 1; }
    sleep() { :; }
    source "${join(dir, "uninstall.sh")}"
  `;
  const result = spawnSync("bash", ["-c", fakes], { cwd: dir, input: "y", encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, TERM: "dumb" } });
  assert.equal(result.status, 0, result.stderr);
  const signals = readFileSync(calls, "utf8").split("\n").filter((line) => line && !line.startsWith("kill -0"));
  return { dir, signals, output: result.stdout };
}

const options = { skip: process.platform === "win32" && "Windows has its own uninstaller" };

test("uninstall stops the server with a normal signal, and never the browser (F-R4-A22-4)", options, (t) => {
  const { dir, signals, output } = uninstall(t);
  assert.deepEqual(signals, [`kill ${SERVER}`]);
  assert.match(output, /Stopped the Aperio server/);
  assert.equal(existsSync(join(dir, "node_modules")), false);
});

test("a server that does not stop is stopped by force, and only the server (F-R4-A22-4)", options, (t) => {
  assert.deepEqual(uninstall(t, { stubborn: true }).signals, [`kill ${SERVER}`, `kill -9 ${SERVER}`]);
});
