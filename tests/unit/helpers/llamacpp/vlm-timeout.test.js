import "#require-box";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { vlmTimeoutMs } from "../../../../lib/helpers/llamacpp/constants.js";

const saved = process.env.LLAMACPP_VLM_TIMEOUT_MS;

afterEach(() => {
  if (saved === undefined) delete process.env.LLAMACPP_VLM_TIMEOUT_MS;
  else process.env.LLAMACPP_VLM_TIMEOUT_MS = saved;
});

describe("vlmTimeoutMs reads the env at call time", () => {
  test("uses 300000 when the env is unset", () => {
    delete process.env.LLAMACPP_VLM_TIMEOUT_MS;
    assert.equal(vlmTimeoutMs(), 300_000);
  });

  test("a value set after import is used", () => {
    process.env.LLAMACPP_VLM_TIMEOUT_MS = "45000";
    assert.equal(vlmTimeoutMs(), 45_000);
  });

  test("a value that is not a number falls back to 300000", () => {
    process.env.LLAMACPP_VLM_TIMEOUT_MS = "soon";
    assert.equal(vlmTimeoutMs(), 300_000);
  });
});
