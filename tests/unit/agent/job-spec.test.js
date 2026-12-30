import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { buildBackgroundJobSpec } from "../../../lib/agent/job-spec.js";

describe("background job spec id", () => {
  test("drops dashes at both ends", () => {
    assert.equal(buildBackgroundJobSpec({ id: "--daily digest!!" }).id, "background.daily-digest");
  });

  test("a cut at the length limit leaves no dash at the end", () => {
    const { id } = buildBackgroundJobSpec({ id: `${"a".repeat(95)}-tail` });
    assert.equal(id, `background.${"a".repeat(95)}`);
  });

  test("a very long run of dashes stays fast", () => {
    const start = performance.now();
    buildBackgroundJobSpec({ id: `a${"-".repeat(200000)}b`, spec: { description: "long" } });
    assert.ok(performance.now() - start < 1000);
  });
});
