const DAY_MS = 24 * 60 * 60 * 1000;

export function sessionRetentionMs() {
  return Math.max(1, Number(process.env.SESSION_RETENTION_DAYS) || 90) * DAY_MS;
}
