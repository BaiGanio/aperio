#!/usr/bin/env node
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, generateDashboard } from "./dashboard-data.js";

generateDashboard({
  label: "harness",
  globalName: "APERIO_HARNESS",
  input: "tests/results/harness-results.json",
  output: "docs/benchmarks/harness/harness-data.js",
  enrich: data => {
    try {
      data.scenarioCount = readdirSync(resolve(ROOT, "tests/harness/scenarios")).filter(f => f.endsWith(".json")).length;
    } catch {
      return;
    }
  },
  scope: () => "",
});
