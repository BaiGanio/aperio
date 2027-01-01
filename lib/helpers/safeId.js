const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(id) {
  return typeof id === "string" && UUID_RE.test(id);
}

export function isSafeId(id) {
  return typeof id === "string" && SAFE_ID_RE.test(id);
}

export function assertSafeId(id, label = "id") {
  if (!isSafeId(id)) throw new Error(`Invalid ${label}: ${JSON.stringify(id)}`);
}
