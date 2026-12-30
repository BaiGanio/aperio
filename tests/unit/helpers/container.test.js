import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { isContainer } from "../../../lib/helpers/container.js";

test("a Kubernetes pod is a container", () => {
  assert.equal(isContainer({ k8sHost: "10.0.0.1", exists: () => false }), true);
});

test("a Docker container is a container", () => {
  assert.equal(isContainer({ k8sHost: undefined, exists: (p) => p === "/.dockerenv" }), true);
});

test("a normal host is not a container", () => {
  assert.equal(isContainer({ k8sHost: undefined, exists: () => false }), false);
});
