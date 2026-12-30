// tests/lib/helpers/ssrfGuard.test.js
// EGRESS-01 — SSRF guard. Uses IP-literal URLs so no DNS/network is needed.

import "#require-box";
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import dnsPromises from "node:dns/promises";
import { EventEmitter } from "node:events";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { assertPublicUrl, isBlockedAddress, makePinnedLookup, safeFetch } from "../../../lib/helpers/ssrfGuard.js";

afterEach(() => {
  delete process.env.APERIO_ALLOW_INTERNAL_FETCH;
  delete process.env.APERIO_EGRESS_ALLOWLIST;
});

async function rejects(url) {
  await assert.rejects(() => assertPublicUrl(url), /SSRF guard/);
}

function mockLookup(t, impl) {
  const lookup = t.mock.method(dnsPromises, "lookup", impl);
  syncBuiltinESMExports();
  t.after(() => { lookup.mock.restore(); syncBuiltinESMExports(); });
  return lookup;
}

async function serveAsPublicHost(t, onRequest) {
  const server = http.createServer(onRequest);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const realRequest = http.request;
  const request = t.mock.method(http, "request", (options, onResponse) =>
    realRequest({ ...options, hostname: "127.0.0.1", port }, onResponse));
  t.after(() => {
    request.mock.restore();
    server.closeAllConnections();
    server.close();
  });
  return "http://93.184.216.34/";
}

describe("isBlockedAddress", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.17.0.2", "192.168.0.5", "169.254.169.254", "100.64.0.1"])
    test(`blocks ${ip}`, () => assert.equal(isBlockedAddress(ip), true));

  for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34"])
    test(`allows ${ip}`, () => assert.equal(isBlockedAddress(ip), false));

  test("blocks IPv6 loopback and link-local", () => {
    assert.equal(isBlockedAddress("::1"), true);
    assert.equal(isBlockedAddress("fe80::1"), true);
    assert.equal(isBlockedAddress("fd00::1"), true);
  });

  for (const ip of [
    "::", "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:7f00:1", "::FFFF:A9FE:A9FE", "::ffff:c0a8:5",
    "::7f00:1", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "64:ff9b:1::1", "2002:7f00:1::",
    "fe80::1%en0", "fe90::1", "febf::1", "fec0::1", "fc00::1",
  ]) test(`blocks ${ip}`, () => assert.equal(isBlockedAddress(ip), true));

  for (const ip of ["2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8", "64:ff9b::808:808", "example.com", ""])
    test(`allows ${ip || "an empty string"}`, () => assert.equal(isBlockedAddress(ip), false));
});

describe("assertPublicUrl", () => {
  test("rejects loopback", () => rejects("http://127.0.0.1/"));
  test("rejects cloud metadata endpoint", () => rejects("http://169.254.169.254/latest/meta-data/"));
  test("rejects private range", () => rejects("http://10.0.0.5:8080/admin"));
  test("rejects Docker bridge", () => rejects("http://172.17.0.1/"));
  test("rejects IPv6 loopback", () => rejects("http://[::1]:3000/"));
  test("rejects IPv4 loopback written as IPv6", () => rejects("http://[::ffff:127.0.0.1]:31337/"));
  test("rejects cloud metadata written as IPv6", () => rejects("http://[::ffff:169.254.169.254]/latest/meta-data/"));
  test("rejects non-HTTP scheme", () => rejects("file:///etc/passwd"));

  test("allows a public IP literal", async () =>
    await assert.doesNotReject(() => assertPublicUrl("http://8.8.8.8/")));

  test("rejects a host that does not resolve", async (t) => {
    mockLookup(t, async () => { throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }); });
    await rejects("http://nonexistent.invalid/");
  });

  test("rejects a host that resolves to no address", async (t) => {
    mockLookup(t, async () => []);
    await rejects("http://empty.invalid/");
  });

  test("APERIO_ALLOW_INTERNAL_FETCH=1 disables the guard", async () => {
    process.env.APERIO_ALLOW_INTERNAL_FETCH = "1";
    await assert.doesNotReject(() => assertPublicUrl("http://127.0.0.1/"));
  });

  test("egress allowlist refuses hosts not listed", async () => {
    process.env.APERIO_EGRESS_ALLOWLIST = "example.com,api.github.com";
    await rejects("http://8.8.8.8/");
  });

  test("egress allowlist permits a listed host", async () => {
    process.env.APERIO_EGRESS_ALLOWLIST = "8.8.8.8";
    await assert.doesNotReject(() => assertPublicUrl("http://8.8.8.8/"));
  });
});

describe("safeFetch redirects", () => {
  test("refuses a redirect to loopback written as IPv6", async (t) => {
    const requests = [];
    const request = t.mock.method(http, "request", (options, onResponse) => {
      requests.push(options.hostname);
      const req = new EventEmitter();
      req.end = () => {
        const res = Object.assign(new EventEmitter(), { statusCode: 302, headers: { location: "http://[::ffff:127.0.0.1]:31337/" } });
        onResponse(res);
        res.emit("end");
      };
      return req;
    });
    t.after(() => request.mock.restore());
    await assert.rejects(() => safeFetch("http://93.184.216.34/"), /SSRF guard: blocked internal address/);
    assert.deepEqual(requests, ["93.184.216.34"]);
  });
});

describe("safeFetch address check", () => {
  test("never falls back to an unchecked fetch when the lookup fails", async (t) => {
    const lookup = mockLookup(t, async () => { throw Object.assign(new Error("SERVFAIL"), { code: "ESERVFAIL" }); });
    const plainFetch = t.mock.method(globalThis, "fetch", async () => new Response("internal"));
    await assert.rejects(() => safeFetch("http://attacker.invalid/x"), /SSRF guard/);
    assert.equal(plainFetch.mock.callCount(), 0);
    assert.equal(lookup.mock.callCount(), 1);
  });

  test("stops a redirect to a host that does not resolve", async (t) => {
    mockLookup(t, async () => { throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }); });
    const plainFetch = t.mock.method(globalThis, "fetch", async () => new Response("internal"));
    const url = await serveAsPublicHost(t, (_req, res) => res.writeHead(302, { location: "http://attacker.invalid/" }).end());
    await assert.rejects(() => safeFetch(url), /SSRF guard/);
    assert.equal(plainFetch.mock.callCount(), 0);
  });
});

describe("safeFetch body", { timeout: 5_000 }, () => {
  test("returns a body that is exactly at the limit", async (t) => {
    const url = await serveAsPublicHost(t, (_req, res) => res.end("x".repeat(1_000)));
    const response = await safeFetch(url, { maxBytes: 1_000 });
    assert.equal((await response.text()).length, 1_000);
  });

  test("rejects a body over the limit and closes the connection", async (t) => {
    let closed;
    const connectionClosed = new Promise(resolve => { closed = resolve; });
    const url = await serveAsPublicHost(t, (req, res) => {
      req.socket.on("close", closed);
      res.write("x".repeat(2_000));
    });
    await assert.rejects(() => safeFetch(url, { maxBytes: 1_000 }), /larger than 1000 bytes/);
    await connectionClosed;
  });

  test("keeps the limit after a redirect", async (t) => {
    const url = await serveAsPublicHost(t, (req, res) => req.url === "/"
      ? res.writeHead(302, { location: "/big" }).end()
      : res.end("x".repeat(2_000)));
    await assert.rejects(() => safeFetch(url, { maxBytes: 1_000 }), /larger than 1000 bytes/);
  });

  test("rejects when the server drops the connection in the middle of the body", async (t) => {
    const url = await serveAsPublicHost(t, (_req, res) => {
      res.writeHead(200, { "content-length": "5000" });
      res.write("partial", () => res.destroy());
    });
    await assert.rejects(() => safeFetch(url), { code: "ECONNRESET" });
  });

  test("rejects when the time limit ends in the middle of the body", async (t) => {
    const url = await serveAsPublicHost(t, (_req, res) => { res.write("partial"); });
    await assert.rejects(() => safeFetch(url, { signal: AbortSignal.timeout(200) }), { name: /AbortError|TimeoutError/ });
  });
});

describe("makePinnedLookup", () => {
  test("answers the scalar form when all is not requested", (t, done) => {
    makePinnedLookup("93.184.216.34", 4)("example.com", {}, (err, address, family) => {
      assert.equal(err, null);
      assert.equal(address, "93.184.216.34");
      assert.equal(family, 4);
      done();
    });
  });

  test("answers the array form when called with { all: true }", (t, done) => {
    makePinnedLookup("93.184.216.34", 4)("example.com", { all: true }, (err, addresses) => {
      assert.equal(err, null);
      assert.deepEqual(addresses, [{ address: "93.184.216.34", family: 4 }]);
      done();
    });
  });

  // Regression for "Invalid IP address: undefined": Node ≥20 sockets default to
  // autoSelectFamily, which calls the custom lookup with { all: true } and
  // expects an array — the old scalar-only callback broke every pinned fetch.
  // Drive a real socket through http.request with the pinned lookup and assert
  // the connection succeeds under the runtime's default socket options.
  test("http.request connects through the pinned lookup (autoSelectFamily)", async () => {
    const server = http.createServer((req, res) => res.end("ok"));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      const body = await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: "pinned-host.invalid", // never resolved: the lookup answers
          port,
          path: "/",
          lookup: makePinnedLookup("127.0.0.1", 4),
        }, (res) => {
          const chunks = [];
          res.on("data", c => chunks.push(c));
          res.on("end", () => resolve(Buffer.concat(chunks).toString()));
        });
        req.on("error", reject);
        req.end();
      });
      assert.equal(body, "ok");
    } finally {
      server.close();
    }
  });
});
