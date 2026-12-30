import { confirmToken } from "../../../lib/security/confirmToken.js";
import { configText } from "../../../lib/config.js";
import { configSettingKey, isConfigLocked } from "../../../lib/config-resolver.js";
import { NET_ASK_MARK } from "../../../lib/helpers/sandboxAsk.js";

const ASK_TIMEOUT_MS = 120_000;
const HEARTBEAT_MS = 10_000;
const DOMAINS_KEY = "APERIO_SANDBOX_ALLOWED_DOMAINS";
const listeners = new Set();
const pending = new Map();
const always = new Set();

export async function withNetAsk(extra, fn) {
  const progressToken = extra?._meta?.progressToken;
  if (progressToken === undefined || typeof extra?.sendNotification !== "function") return fn();
  let progress = 0;
  const notify = (message) => extra.sendNotification({ method: "notifications/progress", params: { progressToken, progress: ++progress, message } }).catch(() => {});
  listeners.add(notify);
  try {
    return await fn();
  } finally {
    listeners.delete(notify);
    if (!listeners.size) for (const id of [...pending.keys()]) finish(id, { allow: false, reason: "the run ended" });
  }
}

export const netAskPending = () => pending.size > 0;

function finish(id, answer) {
  const entry = pending.get(id);
  if (!entry) return null;
  pending.delete(id);
  clearTimeout(entry.timer);
  clearInterval(entry.beat);
  entry.resolve(answer);
  return entry;
}

export function askNetwork({ host, port }) {
  if (always.has(host)) return Promise.resolve(true);
  if (!listeners.size) return Promise.resolve({ allow: false, reason: `${host} is not on the allowed sites list (APERIO_SANDBOX_ALLOWED_DOMAINS)` });
  const id = confirmToken("net");
  const message = NET_ASK_MARK + JSON.stringify({ id, host, port: port ?? null });
  for (const notify of listeners) notify(message);
  return new Promise((resolve) => {
    const beat = setInterval(() => { for (const notify of listeners) notify("waiting for the user"); }, HEARTBEAT_MS);
    const timer = setTimeout(() => finish(id, { allow: false, reason: `no answer about ${host} in 2 minutes` }), ASK_TIMEOUT_MS);
    pending.set(id, { host, resolve, timer, beat });
  });
}

async function rememberHost(host, store) {
  const list = configText(DOMAINS_KEY).split(",").map((domain) => domain.trim()).filter(Boolean);
  if (list.includes(host)) return;
  const value = [...list, host].join(",");
  process.env[DOMAINS_KEY] = value;
  if (!isConfigLocked(DOMAINS_KEY)) await store?.setSetting?.(configSettingKey(DOMAINS_KEY), value);
}

export async function answerNetworkAsk(id, choice, { store } = {}) {
  const entry = finish(id, choice === "deny" ? { allow: false, reason: "the user said no" } : true);
  if (!entry) return { ok: false, text: "This request already ended." };
  if (choice === "always") {
    always.add(entry.host);
    await rememberHost(entry.host, store);
  }
  return { ok: true, host: entry.host };
}

export function resetNetAsk() {
  for (const id of [...pending.keys()]) finish(id, false);
  always.clear();
}
