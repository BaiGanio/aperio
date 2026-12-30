// tests/lib/helpers/capabilities.test.js
//
// Tests for venvPython, pythonInterpreter, detectCapabilities, installPipDeps.
//
// Strategy (proven by sessions.test.js and validateWrittenFile.test.js):
// 1. createRequire() for CJS refs to "fs", "child_process", "os" — the same
//    objects that ESM live bindings read.
// 2. mock.method() at TOP LEVEL on those CJS objects before the dynamic import.
// 3. Mutable closure variables for per-test control.
// 4. mock.restoreAll() once in after().

import "#require-box";
import { describe, test, mock, before, after, afterEach , beforeEach} from "node:test";
import assert from "node:assert/strict";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const fs = require("fs");
const cp = require("child_process");
const os = require("os");

// ─── Real references ──────────────────────────────────────────────────────
const REAL = {
  existsSync:     fs.existsSync,
  execFileSync:   cp.execFileSync,
  execFile:       cp.execFile,
  platform:       os.platform,
};

// ─── Mutable closures (per-test control) ──────────────────────────────────

// Set of virtual "installed" system commands (checked via execFileSync which/where)
let _commandsOnPath = new Set();
// Paths that exist according to existsSync
let _existingPaths = new Set();
// Platform override (null = use real)
let _mockPlatform = null;
// execFile (promisified) behaviors
const _execFileBehaviors = new Map(); // cmd → { succeed: bool, stdout: string, stderr: string, errorMsg: string }

function resetMocks() {
  _commandsOnPath = new Set();
  _existingPaths = new Set();
  _mockPlatform = null;
  _execFileBehaviors.clear();
}

function setOnPath(...cmds) {
  cmds.forEach(c => _commandsOnPath.add(c));
}

function setExists(...paths) {
  paths.forEach(p => _existingPaths.add(p));
}

function setExecFileBehavior(cmd, { succeed = true, stdout = "", stderr = "", errorMsg = "Command failed" } = {}) {
  _execFileBehaviors.set(cmd, { succeed, stdout, stderr, errorMsg });
}

// ─── Top-level mocks ──────────────────────────────────────────────────────

mock.method(fs, "existsSync", (path) => {
  // Only return true for paths explicitly seeded in _existingPaths.
  // NO fall-through to REAL — that would let the developer's real venv
  // or installed tools leak into test results.
  return _existingPaths.has(path);
});

mock.method(cp, "execFileSync", (cmd, args, opts) => {
  // onPath calls: which/where <commandName>
  if (cmd === "which" || cmd === "where") {
    const target = args[0];
    if (_commandsOnPath.has(target)) return Buffer.from("");
    const err = new Error(`ENOENT: ${target} not found`);
    err.code = "ENOENT";
    throw err;
  }
  // canImport calls: <python> -c "import lxml, defusedxml"
  // The python can be "python3", "python", or a full venv path like
  // /path/to/venv/bin/python3.
  if (args[0] === "-c" && args[1]?.startsWith("import ")) {
    const imports = args[1].replace(/^import /, "");
    const mods = imports.split(",").map(m => m.trim());
    const allPresent = mods.every(m => _commandsOnPath.has(`py:${m}`));
    if (allPresent) return Buffer.from("");
    const err = new Error(`ImportError: No module named ...`);
    err.code = "ENOENT";
    throw err;
  }
  throw new Error(`execFileSync not mocked for cmd=${cmd}`);
});

const execFileCalls = [];
const fakeExecFile = (...args) => {
  // Normalize arguments: execFile(file, args?, options?, callback)
  let cmd, cmdArgs, opts, cb;

  // Last arg is always the callback
  cb = args[args.length - 1];
  if (typeof cb !== "function") {
    const err = new Error("execFile: callback required");
    err.code = "ERR_INVALID_ARG_TYPE";
    throw err;
  }

  cmd = args[0];
  if (args.length >= 2 && Array.isArray(args[1])) {
    cmdArgs = args[1];
    opts = args.length >= 3 && typeof args[2] === "object" ? args[2] : {};
  } else if (args.length >= 2 && typeof args[1] === "object" && !Array.isArray(args[1])) {
    opts = args[1];
    cmdArgs = [];
  } else {
    cmdArgs = [];
    opts = {};
  }

  // For path-like commands (/some/path/bin/python3), match by suffix so we don't
  // need an exact path match between the test and the module's path resolution.
  // Also look up by cmd+args key if "-r" is present (for pip install).
  let behavior;
  if (cmdArgs.length > 1 && cmdArgs.includes("-r")) {
    behavior = _execFileBehaviors.get(`${cmd}::install`);
  }
  if (!behavior) {
    behavior = _execFileBehaviors.get(cmd);
  }
  // Fallback: match by basename for path-like cmds
  if (!behavior && (cmd.includes("/") || cmd.includes("\\"))) {
    const base = cmd.split(/[/\\]/).pop();
    behavior = _execFileBehaviors.get(base);
  }
  if (behavior) {
    if (behavior.succeed) {
      cb(null, { stdout: behavior.stdout, stderr: behavior.stderr });
    } else {
      cb(new Error(behavior.errorMsg));
    }
    return;
  }

  // Unknown command — don't fall through to real (that would spawn processes).
  cb(new Error(`execFile not mocked for cmd=${cmd}`));
};
fakeExecFile[promisify.custom] = (cmd, args, opts) => new Promise((resolve, reject) => {
  execFileCalls.push([cmd, ...args]);
  fakeExecFile(cmd, args, opts, (err, result) => (err ? reject(err) : resolve(result)));
});
cp.execFile = fakeExecFile;
syncBuiltinESMExports();

mock.method(os, "platform", () => _mockPlatform ?? REAL.platform());

// ─── Dynamic import ───────────────────────────────────────────────────────

let cap;

before(async () => {
  resetMocks();
  cap = await import("../../../lib/helpers/capabilities.js");
});

after(() => {
  mock.restoreAll();
});

// =============================================================================
// venvPython
// =============================================================================
describe("venvPython()", () => {
  afterEach(() => { resetMocks(); });

  test("returns null when venv python does not exist", () => {
    const result = cap.venvPython();
    assert.equal(result, null);
  });

  test("returns venv python path when it exists", () => {
    const venvPythonPath = require("path").join(cap.VENV_DIR, "bin", "python3");
    setExists(venvPythonPath);

    const result = cap.venvPython();
    assert.equal(result, venvPythonPath);
  });
});

// =============================================================================
// pythonInterpreter
// =============================================================================
describe("pythonInterpreter()", () => {
  afterEach(() => { resetMocks(); });

  test("returns 'python3' when no venv python exists", () => {
    const result = cap.pythonInterpreter();
    assert.equal(result, "python3");
  });

  test("returns venv python path when venv exists", () => {
    const venvPythonPath = require("path").join(cap.VENV_DIR, "bin", "python3");
    setExists(venvPythonPath);

    const result = cap.pythonInterpreter();
    assert.equal(result, venvPythonPath);
  });
});

// =============================================================================
// detectCapabilities — all dependencies present
// =============================================================================
describe("detectCapabilities — all present", () => {
  afterEach(() => { resetMocks(); });

  function setupAllPresent() {
    // python3 on PATH
    setOnPath("python3");
    // venv python exists
    setExists(require("path").join(cap.VENV_DIR, "bin", "python3"));
    // pip packages importable
    setOnPath("py:lxml", "py:defusedxml");
    // soffice and poppler on PATH
    setOnPath("soffice");
    setOnPath("pdftoppm");
  }

  test("returns platform string", () => {
    setupAllPresent();
    const result = cap.detectCapabilities();
    assert.ok(["mac", "linux", "win"].includes(result.platform));
  });

  test("returns venv: true when venv exists", () => {
    setExists(require("path").join(cap.VENV_DIR, "bin", "python3"));
    const result = cap.detectCapabilities();
    assert.equal(result.venv, true);
  });

  test("returns venv: false when no venv", () => {
    // Don't set venv python path
    const result = cap.detectCapabilities();
    assert.equal(result.venv, false);
  });

  test("docx-create tier is always ready", () => {
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[0].id, "docx-create");
    assert.equal(result.tiers[0].ready, true);
  });

  test("docx-edit tier ready when python and pip packages present", () => {
    setupAllPresent();
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[1].id, "docx-edit");
    assert.equal(result.tiers[1].ready, true);
  });

  test("docx-edit tier not ready when python missing", () => {
    // Don't set python3 on path, don't set venv python
    // But set pip packages (though it won't matter since canImport checks py first)
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[1].ready, false);
  });

  test("docx-edit tier not ready when pip packages missing", () => {
    setOnPath("python3");
    // Don't set pip packages
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[1].ready, false);
  });

  test("docx-render tier ready when soffice and poppler present", () => {
    setupAllPresent();
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[2].id, "docx-render");
    assert.equal(result.tiers[2].ready, true);
  });

  test("docx-render tier not ready when soffice missing", () => {
    setOnPath("pdftoppm");
    // Don't set soffice
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[2].ready, false);
  });

  test("docx-render tier not ready when poppler missing", () => {
    setOnPath("soffice");
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[2].ready, false);
  });

  test("deps include install hints when binary missing", () => {
    // Only python3 on path, nothing else
    setOnPath("python3");
    setExists(require("path").join(cap.VENV_DIR, "bin", "python3"));
    setOnPath("py:lxml", "py:defusedxml");

    const result = cap.detectCapabilities();
    // libreoffice dep should have a hint
    const renderDeps = result.tiers[2].deps;
    const loDep = renderDeps.find(d => d.name === "libreoffice");
    assert.ok(loDep.present === false);
    assert.ok(loDep.hint.length > 0, "should have an install hint");
  });

  test("python3 dep hint is empty when python is present", () => {
    setOnPath("python3");
    const result = cap.detectCapabilities();
    const editDeps = result.tiers[1].deps;
    const pyDep = editDeps.find(d => d.name === "python3");
    assert.ok(pyDep.hint === "", "no hint when present");
  });

  test("pip packages dep uses auto=true", () => {
    const result = cap.detectCapabilities();
    const editDeps = result.tiers[1].deps;
    const pipDep = editDeps.find(d => d.name === "lxml, defusedxml");
    assert.equal(pipDep.auto, true);
  });
});

// =============================================================================
// detectCapabilities — sparse / edge cases
// =============================================================================
describe("detectCapabilities — edge cases", () => {
  afterEach(() => { resetMocks(); });

  test("venv present without python3 on PATH still reports hasPython=true", () => {
    // No python3 on PATH, but venv python exists
    setExists(require("path").join(cap.VENV_DIR, "bin", "python3"));
    const result = cap.detectCapabilities();
    // hasPython = onPath("python3") || venvPython() !== null = false || true = true
    const pyDep = result.tiers[1].deps.find(d => d.name === "python3");
    assert.equal(pyDep.present, true, "venv should count as python present");
  });

  test("soffice or libreoffice either one satisfies the dep", () => {
    // Only libreoffice
    setOnPath("libreoffice");
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[2].ready, false, "also needs poppler");
    // The dep shows the one that was found
    const loDep = result.tiers[2].deps.find(d => d.name === "libreoffice");
    assert.equal(loDep.present, true);
  });

  test("sOffice by itself enables docx-render when poppler also present", () => {
    setOnPath("soffice", "pdftoppm");
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[2].ready, true);
  });

  test("libreOffice by itself enables docx-render when poppler also present", () => {
    setOnPath("libreoffice", "pdftoppm");
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[2].ready, true);
  });

  test("docx-edit ready with venv python but no system python3", () => {
    // No python3 on system, but venv exists and pip packages importable
    setExists(require("path").join(cap.VENV_DIR, "bin", "python3"));
    // Set the venv python to be importable (canImport uses the venv python)
    setOnPath("py:lxml", "py:defusedxml");
    const result = cap.detectCapabilities();
    assert.equal(result.tiers[1].ready, true);
  });
});

// =============================================================================
// installPipDeps
// =============================================================================
describe("installPipDeps()", () => {
  afterEach(() => { resetMocks(); });

  beforeEach(() => { execFileCalls.length = 0; });

  const venvPythonPath = () => require("path").join(cap.VENV_DIR, "bin", "python3");
  const pipCalls = () => [
    [venvPythonPath(), "-m", "pip", "install", "--upgrade", "pip"],
    [venvPythonPath(), "-m", "pip", "install", "-r", cap.DOCX_REQUIREMENTS],
  ];

  test("creates venv then installs pip packages", async () => {
    setExists(venvPythonPath());
    setExecFileBehavior("python3", { stdout: "pip upgraded" });
    assert.deepEqual(await cap.installPipDeps(), { ok: true, log: "pip upgraded" });
    assert.deepEqual(execFileCalls, [["python3", "-m", "venv", cap.VENV_DIR], ...pipCalls()]);
  });

  test("skips venv creation when venv already exists", async () => {
    setExists(cap.VENV_DIR, venvPythonPath());
    setExecFileBehavior("python3", { stdout: "pip upgraded" });
    assert.equal((await cap.installPipDeps()).ok, true);
    assert.deepEqual(execFileCalls, pipCalls());
  });

  test("throws when pip fails", async () => {
    setExists(cap.VENV_DIR, venvPythonPath());
    setExecFileBehavior("python3", { succeed: false, errorMsg: "no network" });
    await assert.rejects(() => cap.installPipDeps(), { message: "no network" });
  });

  test("throws when venv python not found after creation", async () => {
    // VENV_DIR doesn't exist (triggers creation), and after creation
    // venv python still doesn't exist
    setExecFileBehavior("python3", { succeed: true });

    // Don't set venv python path
    await assert.rejects(
      () => cap.installPipDeps(),
      { message: /venv creation failed/ }
    );
  });
});

// =============================================================================
// VENV_DIR and DOCX_REQUIREMENTS exports
// =============================================================================
describe("exported constants", () => {
  test("VENV_DIR is a non-empty string", () => {
    assert.ok(typeof cap.VENV_DIR === "string" && cap.VENV_DIR.length > 0);
    assert.ok(cap.VENV_DIR.includes("var/venv") || cap.VENV_DIR.includes("var\\venv"));
  });

  test("DOCX_REQUIREMENTS is a non-empty string", () => {
    assert.ok(typeof cap.DOCX_REQUIREMENTS === "string" && cap.DOCX_REQUIREMENTS.length > 0);
    assert.ok(cap.DOCX_REQUIREMENTS.includes("requirements.txt"));
  });
});

describe("script-sandbox tier", () => {
  beforeEach(() => resetMocks());
  const tier = () => cap.detectCapabilities().tiers.find((t) => t.id === "script-sandbox");

  test("Linux: ready when bwrap, socat and rg are installed", () => {
    _mockPlatform = "linux";
    setOnPath("bwrap", "socat", "rg");
    assert.equal(tier().ready, true);
    assert.deepEqual(tier().deps.map((d) => d.name), ["bwrap", "socat", "rg"]);
  });

  test("Linux: not ready, with an install command, when socat is missing", () => {
    _mockPlatform = "linux";
    setOnPath("bwrap", "rg");
    const t = tier();
    assert.equal(t.ready, false);
    const socat = t.deps.find((d) => d.name === "socat");
    assert.equal(socat.present, false);
    assert.match(socat.hint, /bubblewrap socat ripgrep/);
  });

  test("macOS: built in, nothing to install", () => {
    _mockPlatform = "darwin";
    assert.equal(tier().ready, true);
    assert.deepEqual(tier().deps, []);
  });
});
