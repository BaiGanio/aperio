import "#require-box";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname, "../../..");
const PAGES = ["README.md", "CONTRIBUTING.md", "SECURITY.md", "docs/advanced-guide.md"];

const withoutCode = (markdown) => markdown.replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`\n]*`/g, (code) => code.replace(/[[\]()]/g, ""));
const anchorOf = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
const anchorsIn = (markdown) => new Set([...withoutCode(markdown).matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => anchorOf(heading)));

test("local links in the public Markdown pages lead to a file and a heading that exist", () => {
  const broken = [];
  for (const page of PAGES) {
    const markdown = readFileSync(join(ROOT, page), "utf8");
    for (const [, href] of withoutCode(markdown).matchAll(/\]\((?!https?:|mailto:)([^)\s]+)\)/g)) {
      const [path, fragment] = href.split("#");
      const target = path ? resolve(ROOT, dirname(page), path) : join(ROOT, page);
      if (!target.startsWith(ROOT + sep)) continue;
      if (!existsSync(target)) broken.push(`${page}: ${href}`);
      else if (fragment && target.endsWith(".md") && !anchorsIn(readFileSync(target, "utf8")).has(fragment)) broken.push(`${page}: ${href}`);
    }
  }
  assert.deepEqual(broken, []);
});
