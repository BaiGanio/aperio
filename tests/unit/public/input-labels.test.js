import "#require-box";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const FIELD = /<(?:input|select|textarea)\b[^>]*>/g;
const english = JSON.parse(read("public/locales/en.json"));

for (const path of ["public/index.html", "public/setup.html", "public/codegraph-atlas.html", "docs/index.html"]) {
  const html = read(path).replace(/<style[\s\S]*?<\/style>/g, "");
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));

  test(`every visible field in ${path} has a name for screen readers`, () => {
    for (const [tag] of html.matchAll(FIELD)) {
      if (/\shidden\b|type="hidden"/.test(tag)) continue;
      const id = tag.match(/\bid="([^"]+)"/)?.[1];
      const labelledBy = tag.match(/\baria-labelledby="([^"]+)"/)?.[1];
      const named = /\saria-label="[^"]+"/.test(tag)
        || (labelledBy && ids.has(labelledBy))
        || (id && html.includes(`for="${id}"`))
        || new RegExp(`<label[^>]*>(?:(?!</label>)[\\s\\S])*${id ? `id="${id}"` : "$^"}`).test(html);
      assert.ok(named, tag);
    }
  });

  if (path.startsWith("public/")) {
    test(`every translated field name in ${path} has a text`, () => {
      for (const [, key] of html.matchAll(/data-i18n-attr-aria-label="([^"]+)"/g)) assert.ok(english[key], key);
    });
  }
}
