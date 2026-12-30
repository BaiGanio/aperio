import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertInside } from "../../../skills/pptx/scripts/_lib.js";

test("a normal pptx entry stays inside the output folder", () => {
  for (const name of ["ppt/slide.xml", "[Content_Types].xml", "a/../b.xml"]) {
    assert.doesNotThrow(() => assertInside("/deck/out", name), name);
  }
});

test("an entry that points outside the output folder is refused", () => {
  for (const name of ["../evil.xml", "ppt/../../evil.xml", "/etc/evil.xml", "../out-other/evil.xml"]) {
    assert.throws(() => assertInside("/deck/out", name), { code: "UNSAFE_ENTRY" }, name);
  }
});
