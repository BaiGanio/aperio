import { join, resolve } from "path";

export function runtimeRoot(fallback = process.cwd()) {
  return resolve(process.env.APERIO_RUNTIME_ROOT || fallback);
}

export function varDir(...parts) {
  return join(runtimeRoot(), "var", ...parts);
}
