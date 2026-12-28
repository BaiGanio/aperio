import { devNull } from "os";
import { scriptChildEnv } from "./childEnv.js";
import { GITHUB_AUTH_FLAG } from "./command.js";

const CREATE = new Set(["init", "clone"]);

export function gitCreateLaunch(argv) {
  const auth = argv[1] === GITHUB_AUTH_FLAG ? [GITHUB_AUTH_FLAG] : [];
  const [subcommand, ...rest] = argv.slice(1 + auth.length);
  if (argv[0] !== "git" || !CREATE.has(subcommand)) return null;
  return {
    file: "git",
    args: [...auth, subcommand, "--template=", ...rest],
    env: { ...scriptChildEnv(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: "0" },
    sandboxed: false,
  };
}
