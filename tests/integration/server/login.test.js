import "#require-box";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createAuthGuard } from "../../../lib/helpers/authGuard.js";
import { createNetGuard, buildAllowedHosts } from "../../../lib/helpers/netGuard.js";
import { trustProxies } from "../../../lib/server/trustedProxies.js";
import { readLoginConfig } from "../../../lib/auth/loginConfig.js";
import { createOidcClient } from "../../../lib/auth/oidcClient.js";
import { startFakeOidc } from "../../helpers/fake-oidc.js";
import { jar, loginClient, RETRIED } from "../../helpers/login-client.js";
import logger from "../../../lib/helpers/logger.js";

const SECRET = "fake-client-secret";
const ENV = {
  APERIO_REQUIRE_AUTH: "on",
  APERIO_PUBLIC_URL: "https://aperio.test",
  APERIO_OIDC_CLIENT_ID: "aperio-web",
  APERIO_OIDC_CLIENT_SECRET: SECRET,
};
const KEYS = [...Object.keys(ENV), "APERIO_OIDC_ISSUER", "APERIO_OIDC_ROLE", "APERIO_OIDC_ROLE_CLAIM", "APERIO_OIDC_SCOPES", "APERIO_OIDC_ALLOWED_EMAILS", "APERIO_OIDC_ALLOWED_DOMAINS", "APERIO_LOGIN_HOURS", "APERIO_AUTH_TOKEN", "APERIO_TRUSTED_PROXIES"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

let idp;
let server;
let port;

before(async () => {
  idp = await startFakeOidc({
    clientId: "aperio-web", clientSecret: SECRET, redirectUris: ["https://aperio.test/auth/callback", "http://localhost:31337/auth/callback"],
  });
});
after(async () => {
  await idp?.stop();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

async function listen(client) {
  const app = express();
  trustProxies(app);
  app.use(createNetGuard({ allowedHosts: buildAllowedHosts("127.0.0.1", "aperio.test,aperio.local") }));
  app.use(createAuthGuard({ client }));
  app.use((req, res) => res.send(`app ${req.path}`));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  port = server.address().port;
}

beforeEach(async () => {
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, ENV, { APERIO_OIDC_ISSUER: idp.issuer });
  await listen(createOidcClient(readLoginConfig()));
});
afterEach(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));

const { call, signIn } = loginClient({ idp: () => idp, port: () => port });

describe("without a login", () => {
  test("a page goes to the login server with state, nonce and PKCE", async () => {
    const res = await call("/");
    assert.equal(res.status, 302);
    const url = new URL(res.headers.location);
    assert.equal(url.origin, idp.issuer);
    assert.equal(url.searchParams.get("redirect_uri"), "https://aperio.test/auth/callback");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    for (const key of ["state", "nonce", "code_challenge"]) assert.ok(url.searchParams.get(key));
    assert.equal(res.headers["cache-control"], "no-store");
  });

  test("HEAD, as curl -I sends it, also goes to the login server", async () => {
    const res = await call("/", { method: "HEAD" });
    assert.equal(res.status, 302);
    assert.ok(res.headers.location.startsWith(idp.issuer));
  });

  test("the API, files and other methods never show the app", async () => {
    const cases = [
      ["/api/memories"], ["/API/memories"], ["/api/settings", { method: "PUT", headers: { "x-aperio-client": "1" } }],
      ["/scripts/chat.js", { headers: { "sec-fetch-dest": "script" } }], ["/index.html", { method: "POST" }],
      ["/uploads/a.pdf", { headers: { "sec-fetch-dest": "image" } }],
    ];
    for (const [path, options] of cases) {
      const res = await call(path, options);
      assert.equal(res.status, 401, path);
      assert.equal(res.headers["x-aperio-login"], "required", path);
    }
    for (const path of ["/scratch/x", "/setup", "/help.html", "/%2e%2e/x"]) {
      assert.equal((await call(path)).status, 302, path);
    }
    for (const path of ["/uploads/a.pdf", "/index.js", "/favicon.ico", "/apple-touch-icon.png"]) {
      const res = await call(path);
      assert.equal(res.status, 401, path);
      assert.deepEqual(res.cookies, [], path);
    }
  });

  test("a host other than the public one goes to the public address first", async () => {
    const res = await call("/codegraph-atlas", { headers: { host: "aperio.local" } });
    assert.equal(res.headers.location, "https://aperio.test/codegraph-atlas");
    assert.deepEqual(res.cookies, []);
  });

  test("the GitHub webhook still reaches its own signature check", async () => {
    assert.equal((await call("/api/github/webhook", { method: "POST" })).status, 200);
  });

  test("a machine client with the token passes, a wrong token does not", async () => {
    process.env.APERIO_AUTH_TOKEN = "machine";
    assert.equal((await call("/api/x", { headers: { authorization: "Bearer machine" } })).status, 200);
    assert.equal((await call("/api/x", { headers: { authorization: "Bearer wrong" } })).status, 401);
  });

  test("a login server that does not answer keeps the door closed", async () => {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    const down = async () => { throw new Error("down"); };
    await listen({ startLogin: down, finishLogin: down, logoutUrl: down });
    assert.equal((await call("/")).status, 503);
  });
});

describe("too many calls to the login return page", () => {
  test("are refused before the login server is asked, and other pages still work", async () => {
    for (let i = 0; i < 120; i++) assert.equal((await call("/auth/callback")).status, 302);
    assert.equal((await call("/auth/callback")).status, 429);
    assert.equal((await call("/")).status, 302);
  });

  const callbackFrom = (address) => call("/auth/callback", { headers: { "x-forwarded-for": address } });

  test("behind a trusted proxy, one visitor cannot block the sign-in of another", async () => {
    await restartWith({ APERIO_TRUSTED_PROXIES: "loopback, 10.42.0.0/16" });
    for (let i = 0; i < 120; i++) await callbackFrom(`198.51.100.${i}, 203.0.113.7, 10.42.0.9`);
    assert.equal((await callbackFrom("203.0.113.7")).status, 429, "a made-up first address does not help");
    const start = await call("/");
    const owner = await call(idp.approve(start.headers.location), { headers: { cookie: jar(start.cookies), "x-forwarded-for": "203.0.113.8" } });
    assert.equal(owner.status, 302);
    assert.match(jar(owner.cookies), /__Host-aperio_session=/);
  });

  test("without a trusted proxy, a made-up address does not avoid the limit", async () => {
    for (let i = 0; i < 120; i++) await callbackFrom(`203.0.113.${i}`);
    assert.equal((await callbackFrom("203.0.113.200")).status, 429);
  });

  test("a trusted proxy that is not an address stops the start", () => {
    for (const bad of ["true", "1", "traefik", "10.0.0.0/99"]) {
      process.env.APERIO_TRUSTED_PROXIES = bad;
      assert.throws(() => trustProxies(express()), (err) => err.name === "ConfigError" && err.message.includes("APERIO_TRUSTED_PROXIES"), bad);
    }
  });
});

describe("with a login", () => {
  test("the owner gets in, and back to the page they asked for", async () => {
    const { callback, cookie } = await signIn("/codegraph-atlas?x=1");
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.location, "https://aperio.test/codegraph-atlas?x=1");
    const page = await call("/", { headers: { cookie } });
    assert.equal(page.body, "app /");
    assert.equal(page.headers["cache-control"], "private, no-cache");
    assert.equal((await call("/api/x", { headers: { cookie } })).status, 200);
  });

  test("both cookies are Secure, HttpOnly, Lax and host-only", async () => {
    const { start, callback } = await signIn();
    for (const cookie of [...start.cookies, ...callback.cookies]) {
      assert.match(cookie, /^__Host-/);
      assert.match(cookie, /; Path=\//);
      assert.match(cookie, /; HttpOnly/);
      assert.match(cookie, /; Secure/);
      assert.match(cookie, /; SameSite=Lax/);
      assert.doesNotMatch(cookie, /Domain=/i);
    }
  });

  const refused = {
    "no role": (good) => ({ ...good, resource_access: {} }),
    "another role": (good) => ({ ...good, resource_access: { "aperio-web": { roles: ["viewer"] } } }),
    "the role on another client": (good) => ({ ...good, resource_access: { bgapi: { roles: ["aperio-user"] } } }),
    "a token made for another client (azp)": (good) => ({ ...good, azp: "baiganio-web" }),
    "a role in an access token for another audience": (good) => ({ ...good, aud: "bgapi-api" }),
  };
  for (const [name, change] of Object.entries(refused)) {
    test(`403 for ${name}`, async () => {
      const { callback, cookie } = await signIn("/", { access: change(idp.goodAccess) });
      assert.equal(callback.status, 403);
      assert.equal(cookie, "");
    });
  }

  const broken = {
    "a token with a wrong signature": () => ({ badSignature: true }),
    "a wrong nonce": () => ({ nonce: "other" }),
  };
  for (const [name, approval] of Object.entries(broken)) {
    test(`400 for ${name}`, async () => {
      const { callback, cookie } = await signIn("/", approval());
      assert.equal(callback.status, 400);
      assert.equal(cookie, "");
    });
  }

  test("400 for a callback from another browser, a wrong state, a denial or junk", async () => {
    const start = await call("/");
    const cookie = jar(start.cookies) + RETRIED;
    const good = idp.approve(start.headers.location);
    assert.equal((await call(good, { headers: { cookie: RETRIED } })).status, 400, "no login cookie");
    assert.equal((await call(good.replace(/state=[^&]+/, "state=other"), { headers: { cookie } })).status, 400, "wrong state");
    assert.equal((await call("/auth/callback?error=access_denied", { headers: { cookie } })).status, 400, "denied");
    assert.equal((await call("/auth/callback", { headers: { cookie: "__Host-aperio_login_none=junk" + RETRIED } })).status, 400, "junk");
  });

  test("a PKCE verifier from another attempt does not work", async () => {
    const one = await call("/");
    const two = await call("/");
    const mine = idp.approve(one.headers.location);
    assert.equal((await call(mine, { headers: { cookie: jar(two.cookies) + RETRIED } })).status, 400);
  });

  test("two tabs that start a login at the same time both work, as a phone browser does", async () => {
    const one = await call("/");
    const two = await call("/");
    const cookie = `${jar(one.cookies)}; ${jar(two.cookies)}`;
    for (const start of [one, two]) {
      const callback = await call(idp.approve(start.headers.location), { headers: { cookie } });
      assert.equal(callback.status, 302);
      assert.match(jar(callback.cookies), /__Host-aperio_session=/);
    }
  });

  test("a failed sign-in starts again by itself once, then shows the notice", async () => {
    const first = await call("/auth/callback?code=x&state=unknown-state");
    assert.equal(first.status, 302);
    assert.equal(first.headers.location, "https://aperio.test/");
    const second = await call("/auth/callback?code=x&state=unknown-state", { headers: { cookie: jar(first.cookies) } });
    assert.equal(second.status, 400);
    assert.match(second.body, /did not work/);
  });

  test("started logins do not pile up in the browser", async () => {
    let cookie = "";
    for (let i = 0; i < 4; i++) cookie += `${cookie && "; "}${jar((await call("/", { headers: { cookie } })).cookies)}`;
    const res = await call("/", { headers: { cookie } });
    assert.equal(res.cookies.filter((c) => /Expires=Thu, 01 Jan 1970/.test(c)).length, 4);
  });

  test("logout ends the session here and at the login server", async () => {
    const { cookie } = await signIn();
    const res = await call("/auth/logout", { headers: { cookie, "sec-fetch-site": "same-origin" } });
    const url = new URL(res.headers.location);
    assert.equal(url.href.split("?")[0], `${idp.issuer}/logout`);
    assert.equal(url.searchParams.get("post_logout_redirect_uri"), "https://aperio.test/");
    assert.ok(url.searchParams.get("id_token_hint"));
    assert.equal((await call("/api/x", { headers: { cookie } })).status, 401);
  });

  test("another site cannot sign the owner out", async () => {
    const { cookie } = await signIn();
    assert.equal((await call("/auth/logout", { headers: { cookie, "sec-fetch-site": "cross-site" } })).status, 403);
    assert.equal((await call("/api/x", { headers: { cookie } })).status, 200);
  });
});

async function restartWith(env) {
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  Object.assign(process.env, env);
  await listen(createOidcClient(readLoginConfig()));
}

describe("scopes", () => {
  const askedScope = async () => new URL((await call("/")).headers.location).searchParams.get("scope");

  test("only openid when APERIO_OIDC_SCOPES is empty", async () => {
    assert.equal(await askedScope(), "openid");
  });

  test("openid and the extra scopes when it is set", async () => {
    await restartWith({ APERIO_OIDC_SCOPES: "openid groups" });
    assert.equal(await askedScope(), "openid groups");
  });

  test("openid stays when the setting leaves it out, and no scope comes twice", async () => {
    await restartWith({ APERIO_OIDC_SCOPES: "groups, profile groups" });
    assert.equal(await askedScope(), "openid groups profile");
  });
});

describe("with another login server", () => {
  const opaque = { access: null };
  const withRoleClaim = (path) => restartWith({ APERIO_OIDC_ROLE_CLAIM: path });

  test("Entra ID: roles in the ID token, an access token Aperio cannot read", async () => {
    await withRoleClaim("roles");
    const { callback } = await signIn("/", { ...opaque, id: { roles: ["aperio-user"] } });
    assert.equal(callback.status, 302);
    assert.match(jar(callback.cookies), /__Host-aperio_session=/);
  });

  test("Auth0: a namespaced claim with dots, as one string", async () => {
    await withRoleClaim("https://aperio.test/roles");
    const { callback } = await signIn("/", { ...opaque, id: { "https://aperio.test/roles": "aperio-user" } });
    assert.equal(callback.status, 302);
  });

  test("realm roles in an access token made for Aperio", async () => {
    await withRoleClaim("realm_access.roles");
    const access = { aud: "aperio-web", azp: "aperio-web", realm_access: { roles: ["aperio-user"] } };
    assert.equal((await signIn("/", { access })).callback.status, 302);
  });

  const oktaGroups = { ...opaque, scoped: { groups: { groups: ["Everyone", "aperio-user"] } } };

  test("Okta: groups in the ID token, sent only for the groups scope", async () => {
    await restartWith({ APERIO_OIDC_ROLE_CLAIM: "groups", APERIO_OIDC_SCOPES: "groups" });
    const { callback } = await signIn("/", oktaGroups);
    assert.equal(callback.status, 302);
    assert.match(jar(callback.cookies), /__Host-aperio_session=/);
  });

  test("Okta: 403 without the groups scope, because no groups come back", async () => {
    await withRoleClaim("groups");
    const { callback, cookie } = await signIn("/", oktaGroups);
    assert.equal(callback.status, 403);
    assert.equal(cookie, "");
  });

  test("403 when the role is under another claim", async () => {
    await withRoleClaim("roles");
    const { callback, cookie } = await signIn("/", { ...opaque, id: { groups: ["aperio-user"] } });
    assert.equal(callback.status, 403);
    assert.equal(cookie, "");
  });

  test("the default Keycloak claim ignores roles in an ID token at the top level", async () => {
    const { callback } = await signIn("/", { ...opaque, id: { roles: ["aperio-user"] } });
    assert.equal(callback.status, 403);
  });
});

describe("with an allow-list, as for Google", () => {
  const opaque = { access: null };
  const ana = { email: "ana@gmail.com", email_verified: true };
  const sessionStarted = ({ callback }) => callback.status === 302 && /__Host-aperio_session=/.test(jar(callback.cookies));

  async function refused(approval) {
    const { callback, cookie } = await signIn("/", approval);
    assert.equal(callback.status, 403);
    assert.equal(cookie, "");
  }

  test("an email on the list gets in, and Aperio asks for the email scope by itself", async () => {
    await restartWith({ APERIO_OIDC_ALLOWED_EMAILS: "ana@gmail.com" });
    assert.ok(sessionStarted(await signIn("/", { ...opaque, scoped: { email: ana } })));
  });

  test("a Google Workspace domain on the list gets in", async () => {
    await restartWith({ APERIO_OIDC_ALLOWED_DOMAINS: "team.com" });
    assert.ok(sessionStarted(await signIn("/", { ...opaque, id: { hd: "team.com" } })));
  });

  test("403 for an email not on the list", async () => {
    await restartWith({ APERIO_OIDC_ALLOWED_EMAILS: "ana@gmail.com" });
    await refused({ ...opaque, id: { email: "eve@gmail.com", email_verified: true } });
  });

  test("403 for an email that is not checked", async () => {
    await restartWith({ APERIO_OIDC_ALLOWED_EMAILS: "ana@gmail.com" });
    await refused({ ...opaque, id: { ...ana, email_verified: false } });
  });

  test("403 when the email is only in the access token", async () => {
    await restartWith({ APERIO_OIDC_ALLOWED_EMAILS: "ana@gmail.com" });
    await refused({ access: { aud: "aperio-web", azp: "aperio-web", ...ana } });
  });

  test("403 with no lists and no role, so it fails closed", async () => {
    await refused({ ...opaque, id: { ...ana, hd: "team.com" } });
  });

  test("the role still lets a person in when the lists are set", async () => {
    await restartWith({ APERIO_OIDC_ALLOWED_EMAILS: "ana@gmail.com", APERIO_OIDC_ALLOWED_DOMAINS: "team.com" });
    assert.ok(sessionStarted(await signIn()));
  });

  test("a refusal logs no email and no domain", async (t) => {
    const warn = t.mock.method(logger, "warn", () => {});
    await restartWith({ APERIO_OIDC_ALLOWED_EMAILS: "ana@gmail.com", APERIO_OIDC_ALLOWED_DOMAINS: "team.com" });
    await refused({ ...opaque, id: { email: "eve@evil.com", email_verified: true, hd: "evil.com" } });
    const logged = warn.mock.calls.map((call) => call.arguments.join(" ")).join("\n");
    assert.ok(logged.includes("[login]"));
    assert.doesNotMatch(logged, /eve@evil\.com|evil\.com|ana@gmail\.com|team\.com/);
  });
});

describe("on this computer, with http://localhost", () => {
  beforeEach(async () => {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    process.env.APERIO_PUBLIC_URL = "http://localhost:31337";
    await listen(createOidcClient(readLoginConfig()));
  });

  test("the login works, with cookies a plain http page can keep", async () => {
    const host = { host: "localhost:31337" };
    const start = await call("/", { headers: host });
    const callback = await call(idp.approve(start.headers.location), { headers: { ...host, cookie: jar(start.cookies) } });
    assert.equal(callback.headers.location, "http://localhost:31337/");
    for (const cookie of [...start.cookies, ...callback.cookies]) {
      assert.match(cookie, /^aperio_(login|session)/);
      assert.doesNotMatch(cookie, /; Secure/);
      assert.match(cookie, /; HttpOnly/);
    }
    assert.equal((await call("/api/x", { headers: { ...host, cookie: jar(callback.cookies) } })).status, 200);
    assert.equal((await call("/api/x", { headers: host })).status, 401);
  });

  test("127.0.0.1, as the browser launcher opens it, goes to localhost", async () => {
    const res = await call("/", { headers: { host: "127.0.0.1:31337" } });
    assert.equal(res.headers.location, "http://localhost:31337/");
  });
});

describe("start", () => {
  test("a missing setting or a plain http address stops Aperio", () => {
    delete process.env.APERIO_OIDC_CLIENT_SECRET;
    assert.throws(() => createAuthGuard(), { name: "ConfigError" });
    process.env.APERIO_OIDC_CLIENT_SECRET = SECRET;
    process.env.APERIO_PUBLIC_URL = "http://aperio.test";
    assert.throws(() => createAuthGuard(), { name: "ConfigError" });
  });
});
