#!/usr/bin/env node
import { resolve } from "node:path";
import { ROOT, generateDashboard, sortedFiles } from "./dashboard-data.js";

function testCountsByFile(suites) {
  const counts = new Map();
  for (const suite of suites || []) {
    for (const test of suite.tests || []) {
      counts.set(test.file, (counts.get(test.file) || 0) + 1);
    }
  }
  return counts;
}

generateDashboard({
  label: "browser",
  globalName: "APERIO_BROWSER",
  input: "tests/results/browser-results.json",
  output: "docs/benchmarks/browser/browser-data.js",
  enrich: data => {
    const counts = testCountsByFile(data.suites);
    data.files = sortedFiles(resolve(ROOT, "tests/browser"), ".spec.js", (rel, size) => {
      const name = rel.replaceAll("\\", "/");
      return { name, size, testCount: counts.get(name) || 0 };
    });
  },
  scope: data => ` across ${data.suites.length} suites`,
});
