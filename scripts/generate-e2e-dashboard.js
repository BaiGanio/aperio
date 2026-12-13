#!/usr/bin/env node
import { resolve } from "node:path";
import { ROOT, generateDashboard, sortedFiles } from "./dashboard-data.js";

generateDashboard({
  label: "e2e",
  globalName: "APERIO_E2E",
  input: "tests/results/e2e-results.json",
  output: "docs/benchmarks/e2e/e2e-data.js",
  enrich: data => {
    try {
      data.files = sortedFiles(resolve(ROOT, "tests/e2e"), ".test.js", (name, size) => ({ name, size }));
    } catch {
      data.files = [];
    }
  },
  scope: data => ` across ${data.suites.length} suites`,
  details: data => (data.files ? [`  Test files: ${data.files.length}`] : []),
});
