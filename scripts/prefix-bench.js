import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import dotenv from "dotenv";
import { IDENTITY_FILES } from "../lib/agent/identity-files.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(ROOT, ".env");
if (existsSync(envPath)) dotenv.config({ path: envPath });

function parseArgs(argv) {
  const out = { runs: 5, system: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--runs") out.runs = Number(argv[++i]);
    else if (argv[i] === "--system") out.system = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!Number.isInteger(out.runs) || out.runs < 1) throw new Error("--runs must be a whole number, 1 or more");
  return out;
}

function defaultSystem() {
  return IDENTITY_FILES
    .map((f) => resolve(ROOT, "id", f))
    .filter(existsSync)
    .map((p) => readFileSync(p, "utf-8"))
    .join("\n\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { ensureLlamaCpp } = await import("../lib/helpers/startLlamaCpp.js");
  const { resolveProvider } = await import("../lib/providers/index.js");
  const { runPrefixBench, formatPrefixReport, DEFAULT_TURNS } = await import("../lib/helpers/prefixBench.js");

  const system = args.system ? readFileSync(resolve(args.system), "utf-8") : defaultSystem();
  if (!system.trim()) throw new Error("the system prompt is empty");

  console.log("Starting/confirming the local llama.cpp engine…");
  await ensureLlamaCpp();
  const provider = resolveProvider({ name: "llamacpp" });

  console.log(`Running ${args.runs} × ${DEFAULT_TURNS.length} turns on ${provider.model} (system prompt: ${system.length} chars)…\n`);
  const result = await runPrefixBench({
    provider,
    system,
    runs: args.runs,
    onTurn: ({ run, turn, ms, reuse }) =>
      console.log(`  run ${run} turn ${turn}: ${(ms / 1000).toFixed(2)} s, KV reuse ${reuse === null ? "n/a" : `${(reuse * 100).toFixed(1)} %`}`),
  });
  console.log("\n" + formatPrefixReport(result, { model: provider.model }));
}

main().catch((err) => {
  console.error(`\nprefix:bench failed: ${err.message}`);
  process.exit(1);
});
