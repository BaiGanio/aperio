import { existsSync } from "fs";

export function isContainer({ k8sHost = process.env.KUBERNETES_SERVICE_HOST, exists = existsSync } = {}) {
  return exists("/.dockerenv") || Boolean(k8sHost);
}
