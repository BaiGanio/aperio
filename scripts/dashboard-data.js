import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { readdirSync, statSync } from "node:fs";
import { resolve, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] || fallback : fallback;
}

const webPath = (from, to) => relative(from, to).replaceAll(sep, "/");

export function walkFiles(dir, suffix, onFile, { skipUnreadable = false } = {}) {
  const visit = (current, prefix) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch (err) {
      if (skipUnreadable) return;
      throw err;
    }
    for (const entry of entries) {
      const fullPath = resolve(current, entry.name);
      if (entry.isDirectory()) visit(fullPath, prefix ? `${prefix}/${entry.name}` : entry.name);
      else if (entry.name.endsWith(suffix)) onFile(fullPath, entry.name, prefix);
    }
  };
  visit(dir, "");
}

export function sortedFiles(dir, suffix, describe) {
  const files = [];
  walkFiles(dir, suffix, fullPath => {
    files.push(describe(webPath(dir, fullPath), statSync(fullPath).size));
  });
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

function testFilesByGroup(dir) {
  const groups = {};
  walkFiles(dir, ".test.js", (fullPath, name, prefix) => {
    const group = prefix || "root";
    if (!groups[group]) groups[group] = [];
    groups[group].push({ name, size: statSync(fullPath).size, path: webPath(dir, fullPath) });
  }, { skipUnreadable: true });
  return groups;
}

function gitContext() {
  try {
    const branch = execFileSync("git", ["branch", "--show-current"], { cwd: ROOT }).toString().trim();
    const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim();
    return { branch: branch || process.env.GITHUB_REF_NAME || "unknown", commit };
  } catch {
    return { branch: "unknown", commit: "unknown" };
  }
}

export function generateDashboard({ label, globalName, input, output, unwrap = parsed => parsed, enrich, scope, details = () => [] }) {
  const inputPath = resolve(ROOT, option("--input", input));
  const outputPath = resolve(ROOT, option("--output", output));

  async function run() {
    let data;
    try {
      data = unwrap(JSON.parse(await readFile(inputPath, "utf8")));
    } catch (err) {
      throw new Error(`Failed to read reporter JSON from ${inputPath}: ${err.message}`);
    }
    Object.assign(data, gitContext());
    enrich(data);
    await writeFile(outputPath, `window.${globalName} = ${JSON.stringify(data)};\n`, "utf8");

    const status = data.failed === 0 ? "✅ ALL PASSED" : `❌ ${data.failed} FAILED`;
    console.log(`\n${status}`);
    console.log(`Generated ${outputPath} from ${data.total} tests${scope(data)}`);
    console.log(`  Passed: ${data.passed}  Failed: ${data.failed}  Skipped: ${data.skipped}`);
    console.log(`  Duration: ${(data.duration_ms / 1000).toFixed(2)}s`);
    for (const line of details(data)) console.log(line);
  }

  return run().catch(err => {
    console.error(`${label} dashboard generation failed:`, err.message);
    process.exit(1);
  });
}

export function generateGroupedDashboard(kind) {
  return generateDashboard({
    label: kind,
    globalName: `APERIO_${kind.toUpperCase()}`,
    input: `tests/results/${kind}-results.json`,
    output: `docs/benchmarks/${kind}/${kind}-data.js`,
    unwrap: parsed => parsed[kind] || parsed,
    enrich: data => {
      try {
        data.groups_detail = testFilesByGroup(resolve(ROOT, `tests/${kind}`));
      } catch {
        return;
      }
    },
    scope: data => ` across ${data.groups.length} groups`,
    details: data => (data.groups ? [`  Groups: ${data.groups.map(g => `${g.group}(${g.testCount})`).join(", ")}`] : []),
  });
}
