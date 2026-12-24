import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const BLOCKED_APPS = ["/Applications/Parallels Desktop.app", "/Applications/LibreOffice.app"];
const BLOCKED_PROGRAMS = ["soffice", "prlctl", "docker", "llama-server", "security", "osascript", "open"];

export const FAKE_PROGRAMS = path.join("tests", "bin");

const subpaths = (dirs) => dirs.map((dir) => `(subpath ${JSON.stringify(dir)})`).join(" ");

export function boxProfile({ writable, tag, fakePrograms }) {
  const report = `(with message ${JSON.stringify(tag)})`;
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-write* ${report})`,
    `(allow file-write* ${subpaths(writable)} (subpath "/dev"))`,
    `(deny network-outbound ${report})`,
    `(allow network-outbound (remote ip "localhost:*") ${subpaths(writable)})`,
    `(deny process-exec ${subpaths(BLOCKED_APPS)} (regex #"/(${BLOCKED_PROGRAMS.join("|")})$") ${report})`,
    `(allow process-exec ${subpaths([fakePrograms])})`,
    '(allow process-exec (literal "/bin/ps") (with no-sandbox))',
  ].join("\n");
}

export function boxedCommand({ file, args, root, tag, platform = process.platform, tmp = realpathSync(os.tmpdir()) }) {
  if (platform !== "darwin") return { file, args };
  const writable = [tmp, "/private/tmp", path.join(root, "coverage"), path.join(root, "tests", "results")];
  return { file: SANDBOX_EXEC, args: ["-p", boxProfile({ writable, tag, fakePrograms: path.join(root, FAKE_PROGRAMS) }), file, ...args] };
}

const parseLine = (line) => {
  try { return JSON.parse(line).eventMessage ?? ""; } catch { return ""; }
};

export function parseBlocked(logText, tag) {
  const counts = new Map();
  for (const message of logText.split("\n").map(parseLine)) {
    if (!message.includes(tag)) continue;
    const [, repeats, program, action] = message.match(/^(?:(\d+) duplicate reports? for )?Sandbox: (.+?)\(\d+\) deny\(\d+\) (.*)/) ?? [];
    if (!action) continue;
    const what = `${program} ${action}`;
    counts.set(what, (counts.get(what) ?? 0) + Number(repeats ?? 1));
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([what, times]) => ({ what, times }));
}

export function readBlocked({ tag, seconds }) {
  const { stdout } = spawnSync("/usr/bin/log", [
    "show", "--style", "ndjson", "--last", `${seconds}s`, "--predicate", `sender == "Sandbox" AND eventMessage CONTAINS "${tag}"`,
  ], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return parseBlocked(stdout ?? "", tag);
}
