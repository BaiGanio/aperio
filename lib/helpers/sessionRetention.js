import { configNumber } from "../config.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export function sessionRetentionMs() {
  return configNumber("SESSION_RETENTION_DAYS", { min: 1 }) * DAY_MS;
}
