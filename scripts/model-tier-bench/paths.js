import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeRoot } from "../../lib/helpers/runtimeRoot.js";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const BENCHMARK_ROOT = join(ROOT, "tests", "results", "speed");
export const ARTIFACT_ROOT = process.env.APERIO_BENCHMARK_ROOT || runtimeRoot(ROOT);
export const DEFAULT_MODELS = join(ROOT, "docs/benchmarks/tools/models.json");
export const DEFAULT_CASES = join(ROOT, "docs/benchmarks/tools/cases.json");
export const DEFAULT_FULL_EXAM = join(ROOT, "docs/benchmarks/tools/full-exam.json");
export const FIXTURE = join(ROOT, ".github/capability-exam/exam.memories.json");
export const FIXTURE_CONTRACT = join(ROOT, "docs/benchmarks/tools/fixture-contract.json");
export const WORKSPACE_FIXTURE = join(ROOT, "docs/benchmarks/tools/workspace");
