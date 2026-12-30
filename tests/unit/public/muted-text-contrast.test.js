import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync(resolve(import.meta.dirname, "../../../public/styles/tokens.css"), "utf8");
const SURFACES = ["bg", "bg-panel", "bg-input", "bg-hover", "bg-msg-ai"];
const WCAG_AA = 4.5;

const themeBlocks = [...css.matchAll(/:root\[data-theme="(light|dark|system)"\]\s*\{([^}]*)\}/g)]
  .map(([, theme, body]) => ({
    theme,
    scheme: /color-scheme:\s*(\w+)/.exec(body)[1],
    tokens: Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map(([, name, hex]) => [name, hex])),
  }));

function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe("muted text contrast (#669)", () => {
  test("light, dark and both system themes are found", () => {
    assert.deepEqual(themeBlocks.map(({ theme, scheme }) => `${theme}/${scheme}`).sort(),
      ["dark/dark", "light/light", "system/dark", "system/light"]);
  });

  for (const { theme, scheme, tokens } of themeBlocks) {
    for (const surface of SURFACES) {
      test(`${theme}/${scheme} on --${surface} is at least ${WCAG_AA}`, () => {
        const ratio = contrast(tokens["text-muted"], tokens[surface]);
        assert.ok(ratio >= WCAG_AA, `${ratio.toFixed(2)}`);
      });
    }
  }
});
