import { readFile } from "node:fs/promises";

const API = process.env.SONAR_API_URL || "https://sonarcloud.io/api";
const PAGE = 500;
const { project, groups } = JSON.parse(await readFile(new URL("false-alarms.json", import.meta.url), "utf8"));
const apply = process.argv.includes("--apply");
const token = process.env.SONAR_TOKEN;

async function call(path, options = {}) {
  const response = await fetch(`${API}/${path}`, { ...options, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`SonarQube answered ${response.status} for ${path.split("?")[0]}`);
  return response;
}

async function openIssues(type) {
  const query = new URLSearchParams({ componentKeys: project, types: type, resolved: "false", ps: PAGE });
  const { issues, total } = await (await call(`issues/search?${query}`)).json();
  if (total > PAGE) throw new Error(`${total} open warnings of type ${type}, more than this script reads`);
  return issues;
}

const found = await Promise.all([
  openIssues("VULNERABILITY"),
  openIssues("BUG"),
]);
const open = new Map(found.flat().map((issue) => [issue.key, issue]));
const work = groups
  .map((group) => ({ ...group, issues: group.issues.filter((key) => open.get(key)?.rule === group.rule) }))
  .filter((group) => group.issues.length);
const listed = new Set(work.flatMap((group) => group.issues));

for (const { rule, transition, comment, issues } of work) console.log(`${String(issues.length).padStart(4)}  ${rule}  ${transition}\n      ${comment}`);
const others = [...open.values()].filter((issue) => !listed.has(issue.key));
console.log(`\n${listed.size} false alarms to mark. ${others.length} other open warnings stay open.`);
for (const issue of others) console.log(`  ${issue.rule}  ${issue.component.split(":").pop()}:${issue.line ?? "?"}`);

if (!apply) {
  console.log("\nNothing was changed. Add --apply to mark them.");
} else if (!token) {
  console.error("\nStopped: SONAR_TOKEN is not set.");
  process.exitCode = 1;
} else {
  let marked = 0;
  for (const { transition, comment, issues } of work) {
    const response = await call("issues/bulk_change", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: new URLSearchParams({ issues: issues.join(","), do_transition: transition, comment, sendNotifications: "false" }),
    });
    marked += (await response.json()).success ?? 0;
  }
  console.log(`\nMarked ${marked} of ${listed.size}.`);
  if (marked !== listed.size) process.exitCode = 1;
}
