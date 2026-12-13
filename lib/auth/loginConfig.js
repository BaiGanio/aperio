import { ConfigError } from "../config-resolver.js";
import { configNumber, configText, OFF_WORDS } from "../config.js";
import { keycloakRoleClaim } from "./roleClaim.js";

const NEEDED_KEYS = [
  "APERIO_PUBLIC_URL",
  "APERIO_OIDC_ISSUER",
  "APERIO_OIDC_CLIENT_ID",
  "APERIO_OIDC_CLIENT_SECRET",
];

export function loginRequired() {
  return !OFF_WORDS.has(configText("APERIO_REQUIRE_AUTH").toLowerCase());
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const SCOPE_TOKEN = /^[\x21\x23-\x5B\x5D-\x7E]+$/;
const DOMAIN = "[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+";
const PLAIN_DOMAIN = new RegExp(`^${DOMAIN}$`);
const PLAIN_EMAIL = new RegExp(`^[^\\s@*,]+@${DOMAIN}$`);

const lower = (entry) => entry.toLowerCase();

function readList(key, pattern, what, normalize = (entry) => entry) {
  const entries = configText(key).split(/[\s,]+/).filter(Boolean).map(normalize);
  const bad = entries.find((entry) => !pattern.test(entry));
  if (bad) throw new ConfigError(`${key} has ${what} that is not valid: ${JSON.stringify(bad)}`);
  return entries;
}

function readScopes(askEmail) {
  const extra = readList("APERIO_OIDC_SCOPES", SCOPE_TOKEN, "a scope");
  return [...new Set(["openid", ...(askEmail ? ["email"] : []), ...extra])].join(" ");
}

function readUrl(key) {
  const value = configText(key);
  if (!URL.canParse(value)) throw new ConfigError(`${key} is not a valid URL`);
  const url = new URL(value);
  const local = url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !local) {
    throw new ConfigError(`${key} must start with https:// (http:// works only for localhost)`);
  }
  return url;
}

export function readLoginConfig() {
  const missing = NEEDED_KEYS.filter((key) => !configText(key));
  if (missing.length) {
    throw new ConfigError(`APERIO_REQUIRE_AUTH is on, but these settings are missing: ${missing.join(", ")}`);
  }
  const publicUrl = readUrl("APERIO_PUBLIC_URL");
  const allowedEmails = readList("APERIO_OIDC_ALLOWED_EMAILS", PLAIN_EMAIL, "an email", lower);
  const allowedDomains = readList("APERIO_OIDC_ALLOWED_DOMAINS", PLAIN_DOMAIN, "a domain", lower);
  return {
    publicOrigin: publicUrl.origin,
    publicHost: publicUrl.hostname,
    secure: publicUrl.protocol === "https:",
    issuer: readUrl("APERIO_OIDC_ISSUER"),
    clientId: configText("APERIO_OIDC_CLIENT_ID"),
    roleClaim: configText("APERIO_OIDC_ROLE_CLAIM") || keycloakRoleClaim(configText("APERIO_OIDC_CLIENT_ID")),
    clientSecret: configText("APERIO_OIDC_CLIENT_SECRET"),
    scopes: readScopes(allowedEmails.length > 0 || allowedDomains.length > 0),
    allowedEmails,
    allowedDomains,
    role: configText("APERIO_OIDC_ROLE"),
    sessionMs: configNumber("APERIO_LOGIN_HOURS", { max: 720 }) * 3_600_000,
  };
}
