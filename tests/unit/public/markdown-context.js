import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
export const markdownSource = readFileSync(resolve(here, "../../../public/scripts/markdown.js"), "utf8");

export function loadMarkdownScript() {
  const ctx = createContext({
    window: { addEventListener() {}, Prism: null, mermaid: null },
    document: { addEventListener() {}, querySelectorAll: () => [] },
    console,
    queueMicrotask,
    setTimeout,
  });
  runInContext(markdownSource, ctx);
  return ctx;
}
