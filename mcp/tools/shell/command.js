import { lstat } from "fs/promises";
import { isAbsolute, resolve as resolvePath } from "path";
import { expandTilde, isReadPathAllowed, isScriptPathAllowed, isSecretFile, isWritePathAllowed, realpathSafe, secretPathPatterns } from "../../../lib/routes/paths.js";

// Keep command grammar deliberately smaller than POSIX shell grammar. The
// executor consumes argv arrays directly (shell:false); this parser exists only
// for the backwards-compatible `command` string and supports quoting + pipes.
export const ALLOWED_CMDS = new Set([
  "node", "npm", "git", "mkdir", "ls", "cat", "grep", "rg", "find", "head", "tail", "wc",
  "python3", "pdftoppm",
]);

const onWindows = process.platform === "win32";
const DRIVE = /^[a-z]:/i;

const READ_UTILS   = new Set(["cat", "head", "tail", "grep", "rg", "wc", "ls"]);
const GIT_READONLY = new Set(["log", "status", "diff", "show", "remote", "branch", "rev-parse", "ls-files", "describe", "blame"]);
// "init" is the one git write subcommand allowed via run_shell — it only ever
// creates a repo at a path, which the write-path check below still gates.
const GIT_INIT       = "init";
// add/commit only ever touch the repo at cwd (already write-path-gated by
// run_shell's cwd check), so they carry no remote/network risk.
const GIT_CWD_WRITE   = new Set(["add", "commit"]);
// push/pull/fetch/clone are allowed ONLY against a literal local filesystem
// path — never a URL, an ssh shorthand (user@host:path), or a named remote
// like "origin" (which resolves to whatever the repo's config points at).
// This is the same anti-exfiltration line that keeps curl off ALLOWED_CMDS:
// a network destination cannot be constrained by the path allowlist.
const GIT_LOCAL_REMOTE = new Set(["push", "pull", "fetch", "clone"]);

function isLocalGitPath(value) {
  const hasDrive = onWindows && DRIVE.test(value);
  return looksLikePath(value) && (hasDrive || !/^[^/\\]*:/.test(value));
}

// GITHUB_TOKEN being set IS the opt-in — no separate on/off flag. Read live,
// never cached at module load — .env is loaded by mcp/index.js's module body,
// which can run after this module is first evaluated (see mcp/tools/github.js's
// resolveToken for the same load-order note).
function githubRemoteEnabled() {
  return Boolean(process.env.GITHUB_TOKEN);
}

// Real URL parsing, not a substring test: "https://github.com@evil.com/x" has
// hostname "evil.com" and must be rejected, not matched on "github.com"
// appearing anywhere in the string. Credentials must be absent — the caller
// passes a bare URL and the trusted spawn layer adds the token, so the model
// (or anything that tricked it) never gets to embed its own auth in argv where
// it would end up in logs.
function isGithubRemoteUrl(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  return url.protocol === "https:" && url.hostname.toLowerCase() === "github.com" &&
    !url.username && !url.password;
}

function looksLikeGithubUrl(value) {
  return /^https?:\/\//i.test(value) && /(^|[./@])github\.com([/:]|$)/i.test(value);
}
const GIT_CREATE_FLAGS = {
  init: { bare: new Set(["-q", "--quiet", "--bare"]), valued: new Set(["-b", "--initial-branch"]) },
  clone: { bare: new Set(["-q", "--quiet", "--single-branch", "--no-tags"]), valued: new Set(["-b", "--branch", "--depth"]) },
};
const GIT_EXEC_OPTIONS = ["--config", "--config-env", "--exec-path", "--upload-pack", "--receive-pack", "--exec"];
const GIT_REFUSED_OPTIONS = {
  "--output": "it writes a file. Read the output of the command instead.",
  "--multiple": "it can reach more than one remote.",
};
const REFUSED_OPTIONS = {
  rg: ["--pre", "--hostname-bin", "--follow"],
  grep: ["--dereference-recursive"],
  wc: ["--files0-from"],
};

const isOption = (value, names) => {
  const [name] = value.split("=");
  return name.length > 2 && names.some((known) => known.startsWith(name));
};

function gitCreateArgs(subcommand, rest) {
  const { bare, valued } = GIT_CREATE_FLAGS[subcommand];
  const positionals = [];
  for (let i = 0; i < rest.length; i++) {
    const value = rest[i];
    if (!value.startsWith("-")) {
      positionals.push(value);
      continue;
    }
    if (bare.has(value)) continue;
    const [flag, inline] = value.split(/=(.*)/s);
    if (valued.has(flag)) {
      if (inline === undefined) i++;
      continue;
    }
    return { error: `git ${subcommand} option "${value}" is not allowed via run_shell — allowed: ${[...bare, ...valued].join(", ")}.` };
  }
  return { positionals };
}

const FIND_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprintf", "-fprint", "-fprint0", "-fls", "-files0-from"]);

function syntaxError(message, operator = null) {
  return { error: message, operator };
}

export function parsePipeline(command, { windows = onWindows } = {}) {
  if (typeof command !== "string" || !command.trim()) return syntaxError("No command provided");
  if (/[\0\r\n]/.test(command)) return syntaxError("Newlines and NUL bytes are not allowed in shell commands", "newline");

  const pipeline = [[]];
  let token = "", started = false, quote = null, escaped = false;
  const pushToken = () => {
    if (!started) return;
    pipeline.at(-1).push(token);
    token = "";
    started = false;
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (escaped) {
      token += c;
      started = true;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (c === "'") quote = null;
      else token += c;
      started = true;
      continue;
    }
    if (c === "\\" && (!windows || command[i + 1] === '"')) {
      escaped = true;
      started = true;
      continue;
    }
    if (c === '"') {
      quote = quote === '"' ? null : '"';
      started = true;
      continue;
    }
    if (c === "'") {
      if (quote === '"') token += c;
      else quote = "'";
      started = true;
      continue;
    }

    if (c === ";" || c === "&" || c === "<" || c === ">" || c === "`" ||
        (c === "$" && command[i + 1] === "(")) {
      return syntaxError(`Shell operator "${c === "$" ? "$(" : c}" is not allowed`, c === "$" ? "$(" : c);
    }
    if (c === "|" && quote !== '"') {
      pushToken();
      if (!pipeline.at(-1).length) return syntaxError("Empty command segment — check your pipes", "|");
      pipeline.push([]);
      continue;
    }
    if (/\s/.test(c) && quote !== '"') {
      pushToken();
      continue;
    }
    token += c;
    started = true;
  }

  if (escaped) return syntaxError("Command ends with an incomplete escape");
  if (quote) return syntaxError("Command contains an unmatched quote");
  pushToken();
  if (!pipeline.at(-1).length) return syntaxError("Empty command segment — check your pipes", "|");
  return { pipeline };
}

export function looksLikePath(value, windows = onWindows) {
  return value.startsWith("~") || value.includes("/") || (windows && (value.includes("\\") || DRIVE.test(value)));
}

const PATH_START = onWindows ? /\.\.|[/\\~]|[a-z]:/i : /\.\.|[/~]/;

const isFileIn = (cwd, name) => name !== "" && lstat(resolvePath(cwd, name)).then(() => true, () => false);

async function firstFile(cwd, names) {
  for (const name of names) if (await isFileIn(cwd, name)) return name;
  return null;
}

async function pathIn(value, cwd) {
  if (!value.startsWith("-") || value.startsWith("--")) {
    const path = value.startsWith("--") ? value.split(/=(.*)/s)[1] ?? "" : value;
    return looksLikePath(path) ? path : firstFile(cwd, [path]);
  }
  const start = value.search(PATH_START);
  return start < 0 ? firstFile(cwd, Array.from(value.slice(2), (_, i) => value.slice(i + 2))) : value.slice(start);
}

function resolveArg(value, cwd) {
  if (value.startsWith("~") || isAbsolute(value)) return value;
  return resolvePath(cwd, value);
}

const CAPABILITY_GATES = { read: isReadPathAllowed, write: isWritePathAllowed, script: isScriptPathAllowed };

async function pathError(program, value, capability, cwd) {
  const path = resolveArg(value, cwd);
  if (await CAPABILITY_GATES[capability](path)) {
    const full = expandTilde(path);
    return isSecretFile(full) || isSecretFile(await realpathSafe(full)) ? `${program}: secret or credential files are not allowed: ${value}` : null;
  }
  return capability === "read"
    ? `${program}: file is not in an allowed read path: ${value}`
    : `${program}: script path is not in an allowed path: ${value}`;
}

async function pathsError(program, args, capability, cwd) {
  for (const value of args) {
    const path = await pathIn(value, cwd);
    const error = path && await pathError(program, path, capability, cwd);
    if (error) return error;
  }
  return null;
}

function isNodeEvalFlag(value) {
  return /^(--[\w-]+=)?(data|file|blob):/i.test(value) || /^-[ep]+$/.test(value) || /^--(eval|print)(=|$)/.test(value) || /^-(e|p)=/.test(value) || value === "-";
}

function pythonEvalFlag(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-") return args[i];
    if (!args[i].startsWith("-")) return undefined;
    const [, flag, attached] = args[i].match(/^-[^-cmWX]*([cmWX])(.*)$/s) ?? [];
    if (flag === "c") return args[i];
    if (flag === "m") return undefined;
    if (flag && !attached) i++;
  }
  return undefined;
}

export async function validateCommand(program, args, cwd) {
  if (!ALLOWED_CMDS.has(program)) {
    return `Command not allowed: "${program}". Allowed: ${[...ALLOWED_CMDS].join(", ")}`;
  }
  if (!Array.isArray(args) || args.some(value => typeof value !== "string")) {
    return `${program}: args must be an array of strings`;
  }

  if (program === "node" || program === "python3") {
    const inline = program === "node" ? args.find(isNodeEvalFlag) : pythonEvalFlag(args);
    if (inline !== undefined) return `${program} inline-code flag "${inline}" is not allowed — create the script with write_file, then run it by path.`;
    return pathsError(program, args, "script", cwd);
  }

  if (program === "git") {
    for (const value of args) {
      if (/^-c(=|$)/.test(value) || isOption(value, GIT_EXEC_OPTIONS)) return `git "${value}" is not allowed — it can execute arbitrary commands.`;
      const refused = Object.keys(GIT_REFUSED_OPTIONS).find(name => isOption(value, [name]));
      if (refused) return `git "${value}" is not allowed — ${GIT_REFUSED_OPTIONS[refused]}`;
    }
    const subcommand = args.find(value => !value.startsWith("-"));
    const subcommandIndex = args.indexOf(subcommand);
    const creates = GIT_CREATE_FLAGS[subcommand];
    if (creates && subcommandIndex !== 0) return `git options before "${subcommand}" are not allowed via run_shell.`;
    const createArgs = creates ? gitCreateArgs(subcommand, args.slice(1)) : null;
    if (createArgs?.error) return createArgs.error;
    const optionError = await pathsError(program, args.filter(value => value.startsWith("-")), "read", cwd);
    if (optionError) return optionError;

    if (subcommand === GIT_INIT) {
      if (createArgs.positionals.length > 1) return `git init takes one folder.`;
      const target = createArgs.positionals[0];
      if (target) {
        const error = await pathError(program, target, "write", cwd);
        if (error) return error;
      }
      return null;
    }

    if (GIT_CWD_WRITE.has(subcommand)) {
      return pathsError(program, args.slice(subcommandIndex + 1), "write", cwd);
    }

    if (GIT_LOCAL_REMOTE.has(subcommand)) {
      const positionals = createArgs ? createArgs.positionals : args.filter((value, i) => i !== subcommandIndex && !value.startsWith("-"));
      const remoteHelp = githubRemoteEnabled() ? "a local filesystem path, or a bare https://github.com/<owner>/<repo>.git URL (no embedded credentials — the token is added automatically)" : "a local filesystem path";
      if (!positionals.length) {
        return `git "${subcommand}" needs an explicit target via run_shell — bare invocations and named remotes (e.g. "origin") are not allowed because they can resolve to an unexpected address. Pass ${remoteHelp}.`;
      }

      const target = positionals[0];
      if (isLocalGitPath(target)) {
        const remoteCapability = subcommand === "push" ? "write" : "read";
        const error = await pathError(program, target, remoteCapability, cwd);
        if (error) return error;
      } else if (githubRemoteEnabled() && isGithubRemoteUrl(target)) {
        // allowed — token presence already confirmed by githubRemoteEnabled()
      } else if (looksLikeGithubUrl(target)) {
        return githubRemoteEnabled()
          ? `git "${subcommand}" target "${target}" is not a valid bare GitHub URL — use exactly https://github.com/<owner>/<repo>.git with no embedded credentials; the token is added automatically.`
          : `git "${subcommand}" to github.com needs GITHUB_TOKEN set in .env.`;
      } else {
        return `git "${subcommand}" target "${target}" must be ${remoteHelp} — ssh remotes and named remotes are not allowed (they can send this repo's contents to an unexpected destination).`;
      }

      if (subcommand === "clone" && positionals[1]) {
        const error = await pathError(program, positionals[1], "write", cwd);
        if (error) return error;
      }
      return null;
    }

    if (!subcommand || !GIT_READONLY.has(subcommand)) {
      return `git "${subcommand ?? "(no subcommand)"}" is not allowed via run_shell — allowed: read-only (${[...GIT_READONLY].join(", ")}), "${GIT_INIT}", ${[...GIT_CWD_WRITE].join(", ")}, and ${[...GIT_LOCAL_REMOTE].join(", ")} (local paths, or github.com if enabled).`;
    }
    const secret = args.find(value => !value.startsWith("-") && value.includes(":") && isSecretFile(resolvePath(cwd, value.split(":").at(-1))));
    if (secret) return `git: secret or credential files are not allowed: ${secret}`;
    return pathsError(program, args.filter((_, i) => i !== subcommandIndex), "read", cwd);
  }

  if (program === "mkdir") {
    for (const value of args) {
      if (value.startsWith("-")) continue;
      const error = await pathError(program, value, "write", cwd);
      if (error) return error;
    }
    return null;
  }

  if (program === "find") {
    for (const value of args) {
      if (FIND_ACTIONS.has(value)) return `find "${value}" is not allowed — it runs arbitrary programs or mutates files.`;
    }
    return pathsError(program, args, "read", cwd);
  }

  if (READ_UTILS.has(program)) {
    const refused = args.find(value => isOption(value, REFUSED_OPTIONS[program] ?? []) || (program === "rg" && /^-[a-zA-Z]*L/.test(value)));
    if (refused) return `${program} "${refused}" is not allowed — it can start a program, follow links or read files from a list.`;
    return pathsError(program, args, "read", cwd);
  }

  if (program === "pdftoppm") {
    const input = args.findIndex(value => /\.pdf$/i.test(value));
    return await pathsError(program, args.slice(input, input + 1), "read", cwd)
      ?? pathsError(program, args.filter((_, i) => i !== input), "write", cwd);
  }

  // npm executes project-controlled scripts and remains part of the explicitly
  // trusted, host-level run_shell surface. Its filesystem reach cannot be
  // contained by argument inspection; cwd is still pinned by the caller.
  return null;
}

const GREP_LINKS = /^(-[EFGHILUVZabchilnoqrsvwxz]*)R/;
const GREP_FOLDERS = /^(-[^-]*[rd]|--rec|--dir)/;

const SECRET_FILTERS = {
  grep: () => secretPathPatterns().map(pattern => pattern.slice("**/".length)).filter(name => !name.includes("/")).map(name => `--exclude=${name}`),
  rg: () => secretPathPatterns().map(pattern => `--iglob=!${pattern}`),
};

export function withoutSecretFiles([program, ...given]) {
  const args = program === "grep" ? given.map(value => value.replace(GREP_LINKS, "$1r")) : given;
  const searches = program === "rg" || (program === "grep" && args.some(value => GREP_FOLDERS.test(value)));
  if (!searches) return [program, ...args];
  const end = args.includes("--") ? args.indexOf("--") : args.length;
  return [program, ...args.slice(0, end), ...SECRET_FILTERS[program](), ...args.slice(end)];
}

const GITHUB_AUTH_ENV = "APERIO_GITHUB_AUTH";
export const GITHUB_AUTH_FLAG = `--config-env=http.https://github.com/.extraheader=${GITHUB_AUTH_ENV}`;

export const githubCredential = (token) => Buffer.from(`x-access-token:${token}`).toString("base64");

function targetsGithub(argv) {
  if (argv[0] !== "git") return false;
  const subcommand = argv.slice(1).find(value => !value.startsWith("-"));
  return GIT_LOCAL_REMOTE.has(subcommand) && argv.some(isGithubRemoteUrl);
}

export function withGithubAuth(argv, token) {
  if (!token || !targetsGithub(argv)) return { argv, env: {} };
  return {
    argv: ["git", GITHUB_AUTH_FLAG, ...argv.slice(1)],
    env: { [GITHUB_AUTH_ENV]: `Authorization: Basic ${githubCredential(token)}`, GIT_TERMINAL_PROMPT: "0" },
  };
}

export async function validatePipeline(pipeline, cwd) {
  for (const argv of pipeline) {
    if (!Array.isArray(argv) || !argv.length) return "Empty command segment — check your pipes";
    const error = await validateCommand(argv[0], argv.slice(1), cwd);
    if (error) return error;
  }
  return null;
}
