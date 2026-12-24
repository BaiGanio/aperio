import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const BLOCKED_APPS = ["/Applications/Parallels Desktop.app", "/Applications/LibreOffice.app"];
const BLOCKED_PROGRAMS = ["soffice", "prlctl", "docker", "llama-server", "security", "osascript", "open"];

const subpaths = (dirs) => dirs.map((dir) => `(subpath ${JSON.stringify(dir)})`).join(" ");

export function boxProfile({ writable }) {
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${subpaths(writable)} (subpath "/dev"))`,
    "(deny network-outbound)",
    `(allow network-outbound (remote ip "localhost:*") ${subpaths(writable)})`,
    `(deny process-exec ${subpaths(BLOCKED_APPS)} (regex #"/(${BLOCKED_PROGRAMS.join("|")})$"))`,
  ].join("\n");
}

export function boxedCommand({ file, args, root, platform = process.platform, tmp = realpathSync(os.tmpdir()) }) {
  if (platform !== "darwin") return { file, args };
  const writable = [tmp, "/private/tmp", path.join(root, "coverage"), path.join(root, "tests", "results")];
  return { file: SANDBOX_EXEC, args: ["-p", boxProfile({ writable }), file, ...args] };
}
