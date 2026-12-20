import { devNull } from "os";
import { scriptChildEnv } from "./childEnv.js";

const CREATE = new Set(["init", "clone"]);

export function gitCreateLaunch(argv) {
  if (argv[0] !== "git" || !CREATE.has(argv[1])) return null;
  return {
    file: "git",
    args: [argv[1], "--template=", ...argv.slice(2)],
    env: { ...scriptChildEnv(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: "0" },
    sandboxed: false,
  };
}
