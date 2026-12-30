import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const BLOCKED_APPS = ["/Applications/Parallels Desktop.app", "/Applications/LibreOffice.app"];
const BLOCKED_PROGRAMS = ["soffice", "prlctl", "docker", "llama-server", "security", "osascript", "open"];

export const FAKE_PROGRAMS = path.join("tests", "bin");

const BOX_PROBE = path.join("tests", "box-probe.txt");

const PRIVATE_IN_REPO = [".sqlite", "var", "trash"];

const subpaths = (dirs) => dirs.map((dir) => `(subpath ${JSON.stringify(dir)})`).join(" ");

const isInside = (dir, parent) => dir.startsWith(parent + path.sep);

function foldersAbove(dir) {
  const parent = path.dirname(dir);
  return parent === dir ? [dir] : [parent, ...foldersAbove(parent)];
}

function homeReadRules({ home, root, node, writable, readable: extraReadable, report }) {
  const nodeFolder = path.dirname(path.dirname(node));
  const readable = [root, ...writable, ...extraReadable, ...(isInside(nodeFolder, home) ? [nodeFolder] : [])];
  const above = [...new Set(readable.flatMap(foldersAbove))].map((dir) => `(literal ${JSON.stringify(dir)})`).join(" ");
  return [
    `(deny file-read* ${subpaths([home])} ${report})`,
    `(allow file-read-metadata ${above})`,
    `(allow file-read* ${subpaths(readable)} (literal ${JSON.stringify(node)}))`,
    `(deny file-read-data ${subpaths(PRIVATE_IN_REPO.map((name) => path.join(root, name)))} ${report})`,
    ...[".env", BOX_PROBE].map((name) => `(deny file-read-data (literal ${JSON.stringify(path.join(root, name))}) (with no-report))`),
  ];
}

export function boxProfile({ writable, readable = [], programs = [], tag, fakePrograms, home, root, node }) {
  const report = `(with message ${JSON.stringify(tag)})`;
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-write* ${report})`,
    `(allow file-write* ${subpaths(writable)} (subpath "/dev"))`,
    ...homeReadRules({ home, root, node, writable, readable, report }),
    `(deny network-outbound ${report})`,
    `(allow network-outbound (remote ip "localhost:*") ${subpaths(writable)})`,
    `(deny process-exec ${subpaths(BLOCKED_APPS)} (regex #"/(${BLOCKED_PROGRAMS.join("|")})$") ${report})`,
    `(allow process-exec ${subpaths([fakePrograms])})`,
    ...programs.map((program) => `(allow process-exec (literal ${JSON.stringify(program)}))`),
    '(allow process-exec (literal "/bin/ps") (with no-sandbox))',
  ].join("\n");
}

export function boxedCommand({
  file, args, root, tag, readable = [], programs = [], platform = process.platform,
  tmp = realpathSync(os.tmpdir()), home = realpathSync(os.userInfo().homedir),
}) {
  if (platform !== "darwin") return { file, args };
  const writable = [tmp, "/private/tmp", path.join(root, "coverage"), path.join(root, "tests", "results")];
  return { file: SANDBOX_EXEC, args: ["-p", boxProfile({ writable, readable, programs, tag, fakePrograms: path.join(root, FAKE_PROGRAMS), home, root, node: file }), file, ...args] };
}

export function boxEnv({ env, root, node, fakeHome, home = os.userInfo().homedir }) {
  const programs = env.PATH.split(path.delimiter).filter((dir) => dir !== home && !isInside(dir, home) && !dir.startsWith("~"));
  return {
    ...env,
    HOME: fakeHome,
    PATH: [path.join(root, FAKE_PROGRAMS), path.dirname(node), ...programs].join(path.delimiter),
  };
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
