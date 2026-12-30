import { resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dirname, "../..");

export const householdRoot = (env = process.env) => env.HOUSEHOLD_ROOT ?? "/Users/lk/Projects/household";

export const runArchiveDir = (env = process.env) => resolve(REPO_ROOT, env.DOCINT_RUN_ARCHIVE_DIR ?? "tests/results/docint-runs");
