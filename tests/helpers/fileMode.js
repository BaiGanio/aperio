import assert from "node:assert/strict";
import { statSync } from "node:fs";

const HAS_MODES = process.platform !== "win32";

export const needsFileModes = { skip: !HAS_MODES && "Windows has no POSIX file modes" };

export function assertMode(path, expected, message) {
  if (HAS_MODES) assert.equal(statSync(path).mode & 0o777, expected, message);
}
