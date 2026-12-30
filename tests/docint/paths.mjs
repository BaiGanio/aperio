import { resolve } from "node:path";

export const householdRoot = (env = process.env) => env.HOUSEHOLD_ROOT ?? "/Users/lk/Projects/household";

export const runArchiveDir = (env = process.env) => resolve(env.DOCINT_RUN_ARCHIVE_DIR ?? "tests/results/docint-runs");
