import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL("../../../public/scripts/system.js", import.meta.url), "utf8"), context);
const { renderEngineSection } = context;

describe("System panel local model group", () => {
  test("shows CPU as a share of all cores", () => {
    const html = renderEngineSection({ engine: { cpu: 630, rss: 19968 }, cores: 10 });
    assert.match(html, />63%</);
    assert.match(html, /6\.3 of 10 CPU cores/);
    assert.match(html, />19\.5 GB</);
  });

  test("never shows more than the whole computer", () => {
    const html = renderEngineSection({ engine: { cpu: 1040, rss: 10 }, cores: 10 });
    assert.match(html, />100%</);
    assert.match(html, /10 of 10 CPU cores/);
  });

  test("shows that the first CPU reading is not ready", () => {
    const html = renderEngineSection({ engine: { cpu: null, rss: 10 }, cores: 10 });
    assert.match(html, /Measuring/);
    assert.doesNotMatch(html, /0%</);
  });

  test("is hidden without a local engine", () => {
    assert.equal(renderEngineSection({ engine: null, cores: 10 }), "");
    assert.equal(renderEngineSection({ cores: 10 }), "");
  });
});
