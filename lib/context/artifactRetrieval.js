const ARTIFACT_PATH_PREFIX = "artifact://";
const MAX_LINES = 500;
const MAX_LINE_CHARS = 2_000;
const MAX_RESPONSE_BYTES = 32_000;

export function artifactPath(artifactId) {
  return `${ARTIFACT_PATH_PREFIX}${artifactId}`;
}

export function isArtifactPath(path) {
  return typeof path === "string" && path.startsWith(ARTIFACT_PATH_PREFIX);
}

export function artifactLines(text) {
  const lines = [];
  for (const line of String(text).split("\n")) {
    if (line.length <= MAX_LINE_CHARS) {
      lines.push(line);
      continue;
    }
    for (let start = 0; start < line.length; start += MAX_LINE_CHARS) {
      lines.push(line.slice(start, start + MAX_LINE_CHARS));
    }
  }
  return lines;
}

function invalid(message) {
  return `❌ Artifact read error: ${message}`;
}

function takeLines(lines, offset, maxLines) {
  const chunk = [];
  let bytes = 0;
  let end = offset;
  while (end < lines.length && chunk.length < maxLines) {
    const size = Buffer.byteLength(lines[end], "utf8") + 1;
    if (chunk.length && bytes + size > MAX_RESPONSE_BYTES) break;
    chunk.push(lines[end]);
    bytes += size;
    end++;
  }
  return { chunk, end };
}

export function createArtifactReader({ artifactStore } = {}) {
  if (!artifactStore?.read) throw new TypeError("artifactStore with read() is required");

  return function readArtifact(args = {}, owner = null) {
    const path = args?.path;
    const offset = args?.offset ?? 0;
    const maxLines = args?.max_lines ?? MAX_LINES;
    if (!isArtifactPath(path)) return invalid(`path must start with ${ARTIFACT_PATH_PREFIX}`);
    if (!Number.isSafeInteger(offset) || offset < 0) return invalid("offset must be a non-negative integer");
    if (!Number.isSafeInteger(maxLines) || maxLines < 1 || maxLines > MAX_LINES) {
      return invalid(`max_lines must be an integer from 1 to ${MAX_LINES}`);
    }
    if (!owner?.scope || !owner?.ownerId) return invalid("artifact is not available in this run");

    let stored;
    try {
      stored = artifactStore.read({
        scope: owner.scope,
        ownerId: owner.ownerId,
        artifactId: path.slice(ARTIFACT_PATH_PREFIX.length),
      });
    } catch {
      return invalid("artifact was not found or is not accessible");
    }
    if (!stored) return invalid("artifact was not found or is not accessible");

    const lines = artifactLines(stored.content.toString("utf8"));
    if (offset > lines.length) return invalid(`offset is past the end (${lines.length} lines)`);
    const { chunk, end } = takeLines(lines, offset, maxLines);
    const more = end < lines.length ? `\n\n⚠️ Truncated at line ${end}. Use offset: ${end} to continue.` : "";
    return `📄 ${path} (${lines.length} lines):\n\n${chunk.join("\n")}${more}`;
  };
}

export const ARTIFACT_RETRIEVAL_LIMITS = Object.freeze({
  maxLines: MAX_LINES,
  maxLineChars: MAX_LINE_CHARS,
  maxResponseBytes: MAX_RESPONSE_BYTES,
});
