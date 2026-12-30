import "#require-box";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArtifactStore } from "../../../lib/context/artifactStore.js";
import {
  ARTIFACT_RETRIEVAL_LIMITS,
  artifactLines,
  artifactPath,
  createArtifactReader,
  isArtifactPath,
} from "../../../lib/context/artifactRetrieval.js";

const roots = [];

function fixture() {
  const rootDir = mkdtempSync(join(tmpdir(), "aperio-artifact-read-"));
  roots.push(rootDir);
  let nextId = 0;
  const store = createArtifactStore({
    rootDir,
    idFactory: () => `artifact-${++nextId}`,
  });
  return { store, readArtifact: createArtifactReader({ artifactStore: store }) };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("artifact reads with read_file", () => {
  test("an artifact path names the artifact and is told apart from a file path", () => {
    assert.equal(artifactPath("artifact-1"), "artifact://artifact-1");
    assert.equal(isArtifactPath("artifact://artifact-1"), true);
    assert.equal(isArtifactPath("/work/artifact-1"), false);
    assert.equal(isArtifactPath(undefined), false);
  });

  test("pages by line with offset and says where to continue, like read_file", () => {
    const { store, readArtifact } = fixture();
    const metadata = store.put({
      scope: "session",
      ownerId: "session-1",
      sourceTool: "fetch_url",
      content: "a\nb\nc\nd\ne",
    });
    const owner = { scope: "session", ownerId: "session-1" };
    const path = artifactPath(metadata.id);

    const first = readArtifact({ path, offset: 0, max_lines: 2 }, owner);
    assert.equal(first, `📄 ${path} (5 lines):\n\na\nb\n\n⚠️ Truncated at line 2. Use offset: 2 to continue.`);

    const rest = readArtifact({ path, offset: 2 }, owner);
    assert.equal(rest, `📄 ${path} (5 lines):\n\nc\nd\ne`);

    assert.match(readArtifact({ path, offset: 6 }, owner), /offset is past the end \(5 lines\)/);
  });

  test("a very long line is split so every part can be reached and nothing is lost", () => {
    const longLine = "x".repeat(ARTIFACT_RETRIEVAL_LIMITS.maxLineChars * 2 + 5);
    const lines = artifactLines(`start\n${longLine}`);
    assert.equal(lines.length, 4);
    assert.equal(lines.slice(1).join(""), longLine);
  });

  test("one read stays under the byte cap and points to the next line", () => {
    const { store, readArtifact } = fixture();
    const line = "y".repeat(ARTIFACT_RETRIEVAL_LIMITS.maxLineChars);
    const content = Array.from({ length: 40 }, () => line).join("\n");
    const metadata = store.put({ scope: "run", ownerId: "run-1", sourceTool: "fetch_url", content });
    const result = readArtifact({ path: artifactPath(metadata.id) }, { scope: "run", ownerId: "run-1" });
    assert.ok(Buffer.byteLength(result, "utf8") < ARTIFACT_RETRIEVAL_LIMITS.maxResponseBytes + 200);
    assert.match(result, /Use offset: \d+ to continue/);
  });

  test("returns the same denial for invalid and cross-session IDs", () => {
    const { store, readArtifact } = fixture();
    const metadata = store.put({
      scope: "session",
      ownerId: "session-a",
      sourceTool: "web_search",
      content: "private result",
    });

    const invalid = readArtifact(
      { path: artifactPath("missing-artifact") },
      { scope: "session", ownerId: "session-a" },
    );
    const foreign = readArtifact(
      { path: artifactPath(metadata.id) },
      { scope: "session", ownerId: "session-b" },
    );
    assert.equal(invalid, foreign);
    assert.match(foreign, /not found or is not accessible/);
    assert.doesNotMatch(foreign, /session-a|private result/);
  });

  test("rejects bad paths, offsets and line counts before reading", () => {
    const { readArtifact } = fixture();
    const owner = { scope: "run", ownerId: "run-1" };
    assert.match(readArtifact({ path: "/etc/passwd" }, owner), /artifact:\/\//);
    assert.match(readArtifact({ path: artifactPath("artifact-1"), offset: -1 }, owner), /offset/);
    assert.match(
      readArtifact({ path: artifactPath("artifact-1"), max_lines: ARTIFACT_RETRIEVAL_LIMITS.maxLines + 1 }, owner),
      /max_lines/,
    );
    assert.match(readArtifact({ path: artifactPath("../x") }, owner), /not found or is not accessible/);
  });
});
