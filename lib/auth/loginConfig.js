import { ConfigError } from "../config-resolver.js";
import { configNumber, configText, OFF_WORDS } from "../config.js";

const NEEDED_KEYS = [
  "APERIO_PUBLIC_URL",
  "APERIO_OIDC_ISSUER",
  "APERIO_OIDC_CLIENT_ID",
  "APERIO_OIDC_CLIENT_SECRET",
];

export function loginRequired() {
  return !OFF_WORDS.has(configText("APERIO_REQUIRE_AUTH").toLowerCase());
}

function readUrl(key) {
  const value = configText(key);
  if (!URL.canParse(value)) throw new ConfigError(`${key} is not a valid URL`);
  return new URL(value);
}

export function readLoginConfig() {
  const missing = NEEDED_KEYS.filter((key) => !configText(key));
  if (missing.length) {
    throw new ConfigError(`APERIO_REQUIRE_AUTH is on, but these settings are missing: ${missing.join(", ")}`);
  }
  const publicUrl = readUrl("APERIO_PUBLIC_URL");
  if (publicUrl.protocol !== "https:") {
    throw new ConfigError("APERIO_REQUIRE_AUTH is on, so APERIO_PUBLIC_URL must start with https://");
  }
  return {
    publicOrigin: publicUrl.origin,
    publicHost: publicUrl.hostname,
    issuer: readUrl("APERIO_OIDC_ISSUER"),
    clientId: configText("APERIO_OIDC_CLIENT_ID"),
    clientSecret: configText("APERIO_OIDC_CLIENT_SECRET"),
    role: configText("APERIO_OIDC_ROLE"),
    sessionMs: configNumber("APERIO_LOGIN_HOURS", { max: 720 }) * 3_600_000,
  };
}
