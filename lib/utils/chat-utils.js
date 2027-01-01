import net from "net";
import { LANG_NAMES } from "../agent/language.js";
import { columns, write } from "./terminalOutput.js";
import { EN, resolveStrings } from "../terminal/strings.js";

// ─── Config (passed in from chat.js so tests can supply their own) ────────────
export function parseServerPort(env = process.env) {
  return Number.parseInt(env.SERVER_PORT || env.PORT || "31337", 10);
}

// ─── ANSI ─────────────────────────────────────────────────────────────────────
export const R            = "\x1b[0m";
export const BOLD         = "\x1b[1m";
export const DIM          = "\x1b[2m";
export const CYAN         = "\x1b[36m";
export const GRAY         = "\x1b[90m";
export const GREEN        = "\x1b[32m";
export const YELLOW       = "\x1b[33m";
export const RED          = "\x1b[31m";
/** Closest ANSI stand-in for the aurora purple the mascot wears everywhere else. */
export const MAGENTA      = "\x1b[35m";
export const SAVE_CURSOR    = "\x1b[s";
export const RESTORE_CURSOR = "\x1b[u";
export const ERASE_EOL      = "\x1b[K";
export const HIDE_CURSOR    = "\x1b[?25l";
export const SHOW_CURSOR    = "\x1b[?25h";
export const RESET_SCROLL   = "\x1b[r";
export const HEADER_LINES   = 4;

export const moveTo          = (row, col = 1) => `\x1b[${row};${col}H`;

let _headerMode      = "";
let _headerModel     = "";
let _headerDB        = null;
let _headerReasoning = false;
let _headerStatus    = "";
let _headerLang      = "en";
let _headerCtxPct    = null;

export function updateHeaderStorage(db) {
  _headerDB = db;
}

export function redrawHeader() {
  const cols  = columns();
  const sep   = "─".repeat(cols - 2);
  const state = _headerStatus ? `${YELLOW}${_headerStatus}${R}` : `${GREEN}ready${R}`;

  const line1 = `  ${BOLD}${CYAN}✦ Aperio${R}  ${GRAY}•${R}  ${_headerModel}${R}  ${GRAY}•${R}  ${state}`;
  const line2 = `${GRAY}  ${sep}${R}`;
  const line3Parts = [`${GRAY}  type ${R}${BOLD}help${R}${GRAY} for what I can do  ·  ${R}${BOLD}exit${R}${GRAY} to leave${R}`];
  if (_headerReasoning) line3Parts.push(`   ${GRAY}show thinking ${GREEN}on${R}`);
  const line3 = line3Parts.join("");
  const langName = LANG_NAMES[_headerLang] || "English";
  const ctxPart = _headerCtxPct != null ? `  ·  ctx ${_headerCtxPct}%` : "";
  const storagePart = _headerDB ? `  ·  ${_headerDB}` : "";
  const line4 = `${GRAY}${DIM}  ${_headerMode}${storagePart}  ·  ${langName}${ctxPart}${R}`;

  write(`${line1}\n${line2}\n${line3}\n${line4}\n`);
}

export function getHeaderInfo() {
  return { mode: _headerMode, model: _headerModel, db: _headerDB, lang: _headerLang };
}

export function initHeader(mode, model, showReasoning, lang = "en") {
  _headerMode      = mode;
  _headerModel     = model;
  _headerReasoning = showReasoning;
  _headerStatus    = "";
  _headerLang      = lang;
  _headerCtxPct    = null;
  write("\x1b[2J");
  write(moveTo(1));
  redrawHeader();
  write("\n");
}

// The header banner is printed once and scrolls away with the conversation, so
// these setters only update tracked state (read back by getHeaderInfo() and the
// `status` command). They intentionally do NOT repaint — there's no pinned bar
// to repaint, and the spinner already surfaces live working state inline.
export function setHeaderStatus(text) {
  _headerStatus = text;
}

export function updateHeaderModel(model) {
  _headerModel = model.trim();
}

export function updateHeaderLang(lang) {
  _headerLang = lang;
}

export function updateHeaderReasoning(val) {
  _headerReasoning = val;
}

/** Update the context pressure % shown in the navbar. null hides it. */
export function setHeaderCtxPct(pct) {
  _headerCtxPct = pct;
}

// ─── Spinner ──────────────────────────────────────────────────────────────────
export const SPINNER_FRAMES = ["⠋","⠙","⠹","⠸","⠼","⠴","⠦","⠧","⠇","⠏"];
export const SPINNER_STAGES = [
  { after: 0,     key: "spin_thinking"  },
  { after: 3000,  key: "spin_preparing" },
  { after: 7000,  key: "spin_moment"    },
  { after: 12000, key: "spin_still"     },
];

let _spinnerTimer = null;
let _spinnerStart = 0;
let _spinnerFrame = 0;
let _spinnerLabel = "";

export function resolveSpinnerStage(elapsed, S = EN) {
  return S[SPINNER_STAGES.findLast((stage) => elapsed >= stage.after).key];
}

export function startSpinner(label) {
  const fixed = label && label !== "thinking" ? label : null;
  stopSpinner();
  _spinnerStart = Date.now();
  _spinnerFrame = 0;
  const S = resolveStrings(_headerLang);
  _spinnerLabel = fixed || resolveSpinnerStage(0, S);

  function tick() {
    const elapsed = Date.now() - _spinnerStart;
    if (!fixed) _spinnerLabel = resolveSpinnerStage(elapsed, S);
    const frame = SPINNER_FRAMES[_spinnerFrame % SPINNER_FRAMES.length];
    _spinnerFrame++;
    write(`\r\x1b[2K${GRAY}${frame} ${_spinnerLabel}${R}`);
    setHeaderStatus(_spinnerLabel);
  }

  tick();
  _spinnerTimer = setInterval(tick, 80);
}

export function stopSpinner() {
  if (_spinnerTimer) { clearInterval(_spinnerTimer); _spinnerTimer = null; }
  write("\r\x1b[2K");
  setHeaderStatus("");
}

// ─── Readline helpers ─────────────────────────────────────────────────────────
export function ask(rl, question) {
  return new Promise(res => rl.question(question, res));
}

// The input prompt. Shared so readline can be told its prompt is exactly this
// (createInterface({ prompt: QUESTION_PROMPT })) — otherwise readline keeps its
// default "> " and repaints it over "You:" on backspace / line refresh.
export const QUESTION_PROMPT = `${YELLOW}${BOLD}You:${R} `;

export function printQ() {
  if (_spinnerTimer) stopSpinner();
  write(QUESTION_PROMPT);
}

export function clearScreen() {
  write("\x1b[2J");
  write(moveTo(1));
  redrawHeader();
  write("\n");
}

// ─── Port / process helpers ───────────────────────────────────────────────────
export function isPortOpen(port, host = "127.0.0.1") {
  return new Promise(resolve => {
    const sock = new net.Socket();
    sock.setTimeout(600);
    sock.once("connect", () => { sock.destroy(); resolve(true);  });
    sock.once("error",   () => { sock.destroy(); resolve(false); });
    sock.once("timeout", () => { sock.destroy(); resolve(false); });
    sock.connect(port, host);
  });
}

export function pidsOnPort(port, execSync, execFileSync) {
  try {
    const out = execSync("lsof", ["-ti", `tcp:${port}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return [...out.matchAll(/pid=(\d+)/g)].map(m => Number.parseInt(m[1]));
  } catch {}
  try {
    const out = execFileSync("ss", ["-tlnp"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\n")
      .filter(line => line.includes(`:${port} `))
      .join("\n");
    return out.trim().split("\n").map(Number).filter(Boolean);
  } catch {}
  return [];
}

export function killPids(pids) {
  for (const pid of pids) {
    try { process.kill(pid, "SIGTERM"); } catch {}
  }
}

// ─── llama.cpp helpers ────────────────────────────────────────────────────────
export function parseLlamaCppPort(env = process.env) {
  return Number.parseInt(env.LLAMACPP_PORT || "8080", 10);
}

export function llamacppBase(llamacppPort) {
  return process.env.LLAMACPP_BASE_URL || `http://127.0.0.1:${llamacppPort}`;
}

export async function llamacppHealthy(llamacppPort) {
  try {
    const r = await fetch(`${llamacppBase(llamacppPort)}/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch { return false; }
}

// ─── Server probe ─────────────────────────────────────────────────────────────
export async function probeServer(port, WebSocket) {
  return new Promise(resolve => {
    const ws    = new WebSocket(`ws://localhost:${port}`);
    const timer = setTimeout(() => { ws.terminate(); resolve(false); }, 1500);
    ws.on("open",  () => { clearTimeout(timer); ws.close(); resolve(true);  });
    ws.on("error", () => { clearTimeout(timer); resolve(false); });
  });
}

// ─── Memory display ───────────────────────────────────────────────────────────
export function printMemories(memories) {
  if (!memories?.length) { write(`${GRAY}  no memories yet${R}\n\n`); return; }
  write(`\n${CYAN}${BOLD}  memories (${memories.length})${R}\n`);
  for (const m of memories) {
    const filled = Math.min(5, m.importance || 3);
    const stars  = "★".repeat(filled) + "☆".repeat(5 - filled);
    const tags   = m.tags?.length ? `  ${GRAY}[${m.tags.join(", ")}]${R}` : "";
    write(`\n  ${BOLD}${m.title}${R}${tags}  ${GRAY}${stars}${R}\n`);
    write(`  ${GRAY}${m.content}${R}\n`);
  }
  write("\n");
}

// ─── Reasoning model detection ────────────────────────────────────────────────
export function detectMightThink(modelName) {
  return ["deepseek-r1", "qwen3", "qwq"].some(m => modelName.toLowerCase().includes(m));
}

// ─── stderr suppression shim ──────────────────────────────────────────────────
export function makeStderrShim() {
  return (chunk, encoding, callback) => {
    if (typeof encoding === "function") encoding();
    else if (typeof callback === "function") callback();
    return true;
  };
}