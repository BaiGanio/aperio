import "#require-box";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../../../public/scripts/setup.js", import.meta.url), "utf8");
const localScreen = source.slice(source.indexOf("const FALLBACK_MODEL_HF"), source.indexOf("async function loadSpecs"));

function renderPicker(specs) {
  const select = {
    style: {},
    value: "",
    options: [],
    replaceChildren() { this.options = []; },
    appendChild(option) { this.options.push(option); },
  };
  const document = { getElementById: () => select, createElement: () => ({}) };
  const context = vm.createContext({ document, specs });
  vm.runInContext(`${localScreen}\npopulateCachedModels(specs);`, context);
  return { select, selected: () => vm.runInContext("selectedLocalModel", context), pulls: () => vm.runInContext("shouldPullLocalModel", context) };
}

const cachedModels = [{
  repo: "org/Big-GGUF",
  files: [
    { name: "Big-UD-IQ4_XS-00001-of-00002.gguf", model: "org/Big-GGUF:UD-IQ4_XS", sizeGB: 29.8 },
    { name: "Big-Q4_K_M.gguf", model: "org/Big-GGUF:Q4_K_M", sizeGB: 20 },
  ],
}];

test("the setup page shows each cached quant as one choice with its own size", () => {
  const { select } = renderPicker({ recommendedModelHf: "org/Small-GGUF:Q4_K_M", cachedModels });
  const choices = select.options.slice(1);
  assert.deepEqual(choices.map(option => option.value), ["org/Big-GGUF:UD-IQ4_XS", "org/Big-GGUF:Q4_K_M"]);
  assert.match(choices[0].textContent, /org\/Big-GGUF:UD-IQ4_XS \(29\.8 GB\)/);
});

test("picking a cached quant selects exactly that quant and downloads nothing", () => {
  const { select, selected, pulls } = renderPicker({ recommendedModelHf: "org/Small-GGUF:Q4_K_M", cachedModels });
  select.value = "org/Big-GGUF:UD-IQ4_XS";
  select.onchange();
  assert.equal(selected(), "org/Big-GGUF:UD-IQ4_XS");
  assert.equal(pulls(), false);
});

test("a cached model of the recommended family is selected with its quant", () => {
  const { select, selected } = renderPicker({ recommendedModelHf: "org/Big-qat-GGUF:Q4_K_M", cachedModels });
  assert.equal(select.value, "org/Big-GGUF:UD-IQ4_XS");
  assert.equal(selected(), "org/Big-GGUF:UD-IQ4_XS");
});
