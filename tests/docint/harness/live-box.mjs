import { realpathSync } from "node:fs";
import { engineBox } from "../../../scripts/engine-box.js";
import { householdRoot } from "../paths.mjs";

export const LIVE_TESTS = {
  bills: `${import.meta.dirname}/document-intelligence-skill-harness.mjs`,
  simple: `${import.meta.dirname}/gemma-simple-capability-harness.mjs`,
};

export function liveBox({ env = process.env, realpath = realpathSync, ...options } = {}) {
  const box = engineBox({ env, realpath, ...options });
  const household = realpath(householdRoot(env));
  return {
    ...box,
    cwdInRuntimeRoot: true,
    readable: [household, ...box.readable],
    env: { ...box.env, HOUSEHOLD_ROOT: household, DOCINT_EVALUATION_PROVIDER: "llamacpp" },
  };
}
