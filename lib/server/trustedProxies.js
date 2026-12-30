import { ConfigError } from "../config-resolver.js";
import { configText } from "../config.js";

const KEY = "APERIO_TRUSTED_PROXIES";
const BARE_NUMBER = /(^|,)\s*\d+\s*(,|$)/;

export function trustProxies(app) {
  const proxies = configText(KEY);
  if (!proxies) return;
  try {
    if (BARE_NUMBER.test(proxies)) throw new TypeError("a number is not an address");
    app.set("trust proxy", proxies);
  } catch (err) {
    throw new ConfigError(`${KEY} is not valid: ${err.message}`);
  }
}
