import { configOn } from "../../lib/config.js";
import dns from "node:dns/promises";
import net from "node:net";
import http from "node:http";
import https from "node:https";

const PRIVATE_V4 = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
];
const PRIVATE_V6 = [["fe80::", 10], ["fec0::", 10], ["fc00::", 7], ["64:ff9b:1::", 48], ["2002::", 16]];
const V4_IN_V6_PREFIXES = ["::", "64:ff9b::"];

function buildBlockList() {
  const list = new net.BlockList();
  for (const [base, bits] of PRIVATE_V6) list.addSubnet(base, bits, "ipv6");
  for (const [base, bits] of PRIVATE_V4) {
    list.addSubnet(base, bits, "ipv4");
    for (const prefix of V4_IN_V6_PREFIXES) list.addSubnet(prefix + base, 96 + bits, "ipv6");
  }
  return list;
}

const BLOCKED = buildBlockList();

export function isBlockedAddress(ip) {
  const address = String(ip).split("%")[0];
  const family = net.isIP(address);
  return family !== 0 && BLOCKED.check(address, `ipv${family}`);
}

export async function assertPublicUrl(url) {
  if (configOn("APERIO_ALLOW_INTERNAL_FETCH")) return null;

  let parsed;
  try { parsed = new URL(url); }
  catch { throw new Error(`SSRF guard: invalid URL "${url}".`); }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error(`SSRF guard: blocked non-HTTP(S) scheme "${parsed.protocol}".`);

  const host = parsed.hostname.replace(/^\[|\]$/g, "");

  const allowlist = (process.env.APERIO_EGRESS_ALLOWLIST || "")
    .split(",").map(s => s.trim()).filter(Boolean);
  if (allowlist.length && !allowlist.includes(host))
    throw new Error(`SSRF guard: "${host}" is not in APERIO_EGRESS_ALLOWLIST.`);

  if (net.isIP(host)) {
    if (isBlockedAddress(host))
      throw new Error(`SSRF guard: blocked internal address ${host}.`);
    return { hostname: host, addresses: [{ address: host, family: net.isIP(host) }] };
  }

  return { hostname: host, addresses: await resolvePublicAddresses(host) };
}

async function resolvePublicAddresses(host) {
  let addresses;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch (err) {
    throw new Error(`SSRF guard: could not resolve "${host}" (${err.code ?? err.message}).`, { cause: err });
  }
  if (!addresses.length) throw new Error(`SSRF guard: "${host}" has no address.`);
  for (const { address } of addresses) {
    if (isBlockedAddress(address))
      throw new Error(`SSRF guard: "${host}" resolves to internal address ${address}.`);
  }
  return addresses;
}

// ── Safe fetch with DNS pinning ───────────────────────────────────────────────
// Wraps fetch() with a validated, pinned DNS lookup so a rebinding attacker
// cannot swap the IP between validation and connection. Redirects are followed
// manually so every Location is re-validated.

// A `lookup` option that always answers with the pinned IP. Node ≥20 sockets
// default to autoSelectFamily (Happy Eyeballs), which calls lookup with
// { all: true } and expects an ARRAY of { address, family } — the scalar
// callback form makes net read `undefined` and throw ERR_INVALID_IP_ADDRESS
// ("Invalid IP address: undefined"). Honor both shapes.
export function makePinnedLookup(ip, family) {
  return (_hostname, opts, cb) =>
    opts?.all ? cb(null, [{ address: ip, family }]) : cb(null, ip, family);
}

function createResponse(status, headersObj, body) {
  const headers = new Headers();
  if (headersObj) {
    for (const [k, v] of Object.entries(headersObj)) {
      if (v != null) headers.set(k, Array.isArray(v) ? v.join(", ") : String(v));
    }
  }
  return {
    status,
    statusText: `${status}`,
    ok: status >= 200 && status < 400,
    headers,
    text: () => Promise.resolve(body ? body.toString("utf8") : ""),
    arrayBuffer: () => {
      if (!body) return Promise.resolve(new ArrayBuffer(0));
      return Promise.resolve(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
    },
    json: () => Promise.resolve(JSON.parse(body ? body.toString("utf8") : "")),
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const DEFAULT_MAX_BODY_BYTES = 20 * 1024 * 1024;

function readBody(response, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    response.on("error", reject);
    response.on("end", () => resolve(Buffer.concat(chunks)));
    response.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error(`Response is larger than ${maxBytes} bytes.`));
        response.destroy();
        return;
      }
      chunks.push(chunk);
    });
  });
}

export async function safeFetch(url, options = {}, _redirectCount = 0) {
  if (configOn("APERIO_ALLOW_INTERNAL_FETCH")) {
    return fetch(url, options);
  }

  const { addresses: [{ address, family }] } = await assertPublicUrl(url);
  const parsed = new URL(url);
  const mod = parsed.protocol === "https:" ? https : http;

  const resp = await new Promise((resolve, reject) => {
    const req = mod.request({
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: options.method || "GET",
      headers: {
        ...options.headers,
        Host: parsed.host,
      },
      lookup: makePinnedLookup(address, family),
      signal: options.signal,
    }, (res) => {
      readBody(res, options.maxBytes ?? DEFAULT_MAX_BODY_BYTES)
        .then(body => resolve(createResponse(res.statusCode, res.headers, body)), reject);
    });
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });

  if (REDIRECT_STATUSES.has(resp.status)) {
    if (_redirectCount > 10) {
      throw new Error("SSRF guard: too many redirects");
    }
    const location = resp.headers.get("location");
    if (location) {
      const redirectUrl = new URL(location, url).toString();
      return safeFetch(redirectUrl, options, _redirectCount + 1);
    }
  }

  return resp;
}
