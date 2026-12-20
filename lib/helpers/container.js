import { existsSync } from "fs";

export function isContainer({ env = process.env, exists = existsSync } = {}) {
  return exists("/.dockerenv") || Boolean(env.KUBERNETES_SERVICE_HOST);
}
