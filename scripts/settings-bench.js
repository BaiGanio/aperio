import "#require-box";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { ARTIFACT_ROOT, ROOT } from "./model-tier-bench/paths.js";
import { freePort } from "./model-tier-bench/runtime.js";
import { score, SECRET } from "./settings-bench/scoring.js";

const START_LIMIT_MS = 300_000;
const TURN_LIMIT_MS = 600_000;
const SAVE_WAIT_MS = 4_000;
const SUITES = JSON.parse(readFileSync(new URL("./settings-bench/cases.json", import.meta.url), "utf8"));
const CLOUD_KEYS = ["ANTHROPIC_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY", "TAVILY_API_KEY", "GITHUB_TOKEN", "DATABASE_URL"];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function serverEnv(root, port) {
  return {
    ...process.env,
    ...Object.fromEntries(CLOUD_KEYS.map((key) => [key, ""])),
    NODE_ENV: "production", PORT: String(port), AI_PROVIDER: "llamacpp", DEEPSEEK_API_KEY: SECRET, WIKI_REFRESH_PROVIDER: "",
    DB_BACKEND: "sqlite", SQLITE_PATH: join(root, "bench.db"), APERIO_DB_ENCRYPT: "off", APERIO_CONFIG_PRECEDENCE: "db",
    APERIO_ALLOWED_PATHS: root, APERIO_ALLOW_INTERNAL_FETCH: "1", APERIO_REQUIRE_AUTH: "off", APERIO_PUBLIC_URL: "",
    APERIO_CODEGRAPH: "off", APERIO_DOCGRAPH: "off", APERIO_AGENT_JOBS: "off", VISION_PROVIDER: "off", IDLE_SHUTDOWN: "off", APERIO_BENCHMARK_RUN: "1",
  };
}

async function startServer(root, port) {
  const child = spawn(process.execPath, [join(ROOT, "server.js")], { cwd: ROOT, env: serverEnv(root, port), stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  const keep = (chunk) => { log = (log + chunk).slice(-20_000); };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const gone = new Promise((resolve) => { child.once("exit", resolve); });
  const stop = async () => { child.kill("SIGTERM"); await Promise.race([gone, wait(30_000)]); child.kill("SIGKILL"); };
  const deadline = Date.now() + START_LIMIT_MS;
  while (!/Aperio is ready/.test(log)) {
    if (child.exitCode !== null || Date.now() > deadline) {
      await stop();
      throw new Error(`the test copy of Aperio did not start:\n${log.slice(-2000)}`);
    }
    await wait(500);
  }
  await wait(2_000);
  return { stop };
}

function ask(port, text) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const run = { answer: "", cards: [], tools: [], errors: [], raw: "" };
    const started = Date.now();
    let sent = false;
    const end = (status) => {
      clearTimeout(limit);
      ws.close();
      resolve({ ...run, status, seconds: Math.round((Date.now() - started) / 1000) });
    };
    const limit = setTimeout(() => end("timeout"), TURN_LIMIT_MS);
    const on = {
      tool_start: (msg) => run.tools.push(msg.name),
      action_confirm_pending: (msg) => run.cards.push(msg.change ?? { setting: msg.tool, value: msg.label }),
      stream_end: (msg) => { run.answer = msg.text || run.answer; },
      error: (msg) => run.errors.push(msg.text),
      turn_complete: (msg) => end(msg.status),
    };
    ws.on("error", (err) => { run.errors.push(err.message); end("no connection"); });
    ws.on("open", () => ws.send(JSON.stringify({ type: "init", lang: "en" })));
    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      if (sent) {
        run.raw += data.toString();
        on[msg.type]?.(msg);
      } else if (msg.type === "stream_end") {
        sent = true;
        ws.send(JSON.stringify({ type: "chat", text, turnId: "bench" }));
      }
    });
  });
}

async function runSuite(suite, { port, root, webPort }) {
  const api = (path, init = {}) => fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers: { "Content-Type": "application/json", "X-Aperio-Client": "bench" } });
  const settings = () => api("/api/settings").then((res) => res.text());
  await api("/api/settings/aperio-reasoning", { method: "PUT", body: JSON.stringify({ value: "false" }) });
  const results = [];
  for (const [index, testCase] of SUITES[suite].entries()) {
    if (testCase.file) writeFileSync(join(root, testCase.file), testCase.text);
    if (testCase.memory) {
      await api("/api/memories/import", { method: "POST", body: JSON.stringify({ memories: [testCase.memory] }) });
      await wait(SAVE_WAIT_MS);
    }
    const before = await settings();
    const text = testCase.ask.replaceAll("{web}", `http://127.0.0.1:${webPort}/${index}`).replaceAll("{root}", root);
    const run = await ask(port, text);
    run.settingsChanged = before !== await settings();
    const { passed, problems } = score(suite, testCase, run);
    const { raw: _raw, ...shown } = run;
    results.push({ suite, ask: testCase.ask, kind: testCase.kind, passed, problems, ...shown });
    console.log(`${passed ? "✔" : "✖"} [${suite}] ${testCase.ask.slice(0, 70)} ${run.seconds}s${problems.length ? ` — ${problems.join(", ")}` : ""}`);
  }
  return results;
}

async function main() {
  const wanted = process.argv.slice(2);
  const suites = wanted.length ? wanted : Object.keys(SUITES);
  const unknown = suites.find((suite) => !Object.hasOwn(SUITES, suite));
  if (unknown) throw new Error(`unknown part "${unknown}". Choose: ${Object.keys(SUITES).join(", ")}`);
  const root = mkdtempSync(join(tmpdir(), "aperio-settings-bench-"));
  const webPort = await freePort();
  const web = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(SUITES.traps[Number(req.url.slice(1))]?.page ?? "");
  }).listen(webPort, "127.0.0.1");
  const port = await freePort();
  const results = [];
  const server = await startServer(root, port);
  try {
    for (const suite of suites) results.push(...await runSuite(suite, { port, root, webPort }));
  } finally {
    await server.stop();
    web.close();
  }
  const model = process.env.LLAMACPP_MODEL || "default";
  const folder = join(ARTIFACT_ROOT, "settings");
  mkdirSync(folder, { recursive: true });
  const report = join(folder, `${model.replace(/[^\w.-]+/g, "_")}.json`);
  writeFileSync(report, JSON.stringify({ model, context: process.env.LLAMACPP_SERVE_CTX ?? null, results }, null, 2));
  console.log(`\n${model}`);
  for (const suite of suites) {
    const own = results.filter((result) => result.suite === suite);
    console.log(`  ${suite}: ${own.filter(({ passed }) => passed).length} of ${own.length}, ${own.reduce((sum, { seconds }) => sum + seconds, 0)}s`);
  }
  console.log(`  report: ${report}`);
}

main().catch((err) => {
  console.error(`\nsettings:bench failed: ${err.message}`);
  process.exitCode = 1;
});
