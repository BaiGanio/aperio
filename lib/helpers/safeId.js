const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isSafeId(id) {
  return typeof id === "string" && SAFE_ID_RE.test(id);
}

export function assertSafeId(id, label = "id") {
  if (!isSafeId(id)) throw new Error(`Invalid ${label}: ${JSON.stringify(id)}`);
}
