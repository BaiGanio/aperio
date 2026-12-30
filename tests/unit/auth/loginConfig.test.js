import "#require-box";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { loginRequired, readLoginConfig } from "../../../lib/auth/loginConfig.js";

const GOOD = {
  APERIO_REQUIRE_AUTH: "on",
  APERIO_PUBLIC_URL: "https://aperio.test",
  APERIO_OIDC_ISSUER: "https://auth.test/realms/x",
  APERIO_OIDC_CLIENT_ID: "aperio-web",
  APERIO_OIDC_CLIENT_SECRET: "top-secret-value",
};
const KEYS = [...Object.keys(GOOD), "APERIO_OIDC_ROLE", "APERIO_OIDC_ROLE_CLAIM", "APERIO_OIDC_SCOPES", "APERIO_OIDC_ALLOWED_EMAILS", "APERIO_OIDC_ALLOWED_DOMAINS", "APERIO_LOGIN_HOURS"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

beforeEach(() => {
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, GOOD);
});
afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("loginRequired", () => {
  for (const value of ["", "off", "OFF", "0", "false", "no"]) {
    test(`"${value}" means no login`, () => {
      process.env.APERIO_REQUIRE_AUTH = value;
      assert.equal(loginRequired(), false);
    });
  }
  for (const value of ["on", "1", "true", "yes", "ONN"]) {
    test(`"${value}" means login, so a typing mistake fails closed`, () => {
      process.env.APERIO_REQUIRE_AUTH = value;
      assert.equal(loginRequired(), true);
    });
  }
});

describe("readLoginConfig", () => {
  test("reads good settings with the default role and lifetime", () => {
    const settings = readLoginConfig();
    assert.equal(settings.publicOrigin, "https://aperio.test");
    assert.equal(settings.role, "aperio-user");
    assert.equal(settings.sessionMs, 12 * 3_600_000);
    assert.equal(settings.roleClaim, "resource_access.aperio-web.roles");
    assert.equal(settings.scopes, "openid");
    assert.deepEqual(settings.allowedEmails, []);
    assert.deepEqual(settings.allowedDomains, []);
  });

  test("reads the allow-lists in lower case, split by spaces or commas", () => {
    process.env.APERIO_OIDC_ALLOWED_EMAILS = "Ana@Team.COM, bo@gmail.com  cy@x.io";
    process.env.APERIO_OIDC_ALLOWED_DOMAINS = "Team.COM";
    const settings = readLoginConfig();
    assert.deepEqual(settings.allowedEmails, ["ana@team.com", "bo@gmail.com", "cy@x.io"]);
    assert.deepEqual(settings.allowedDomains, ["team.com"]);
  });

  test("only spaces and commas give an empty list", () => {
    process.env.APERIO_OIDC_ALLOWED_EMAILS = " , ,";
    assert.deepEqual(readLoginConfig().allowedEmails, []);
    assert.equal(readLoginConfig().scopes, "openid");
  });

  for (const [key, value] of [["APERIO_OIDC_ALLOWED_EMAILS", "ana@team.com"], ["APERIO_OIDC_ALLOWED_DOMAINS", "team.com"]]) {
    test(`asks for the email scope by itself when ${key} is set`, () => {
      process.env[key] = value;
      assert.equal(readLoginConfig().scopes, "openid email");
      process.env.APERIO_OIDC_SCOPES = "email groups";
      assert.equal(readLoginConfig().scopes, "openid email groups");
    });
  }

  const badEntries = {
    APERIO_OIDC_ALLOWED_EMAILS: ["*@team.com", "team.com", "@team.com", "a@", "a@@b.com", "ana@team", "ana@*.team.com"],
    APERIO_OIDC_ALLOWED_DOMAINS: ["@team.com", "*.team.com", "ana@team.com", "team", "-team.com", "team..com"],
  };
  for (const [key, values] of Object.entries(badEntries)) {
    for (const value of values) {
      test(`refuses ${key}=${value}`, () => {
        process.env[key] = value;
        assert.throws(readLoginConfig, (err) => err.name === "ConfigError" && err.message.includes(key)
          && !err.message.includes(GOOD.APERIO_OIDC_CLIENT_SECRET));
      });
    }
  }

  test("always asks for openid, plus the extra scopes", () => {
    process.env.APERIO_OIDC_SCOPES = "groups,profile";
    assert.equal(readLoginConfig().scopes, "openid groups profile");
  });

  for (const value of ['groups "x"', "groups\\x", "gr\x01oups"]) {
    test(`refuses a scope that is not valid: ${JSON.stringify(value)}`, () => {
      process.env.APERIO_OIDC_SCOPES = value;
      assert.throws(readLoginConfig, (err) => err.name === "ConfigError" && err.message.includes("APERIO_OIDC_SCOPES"));
    });
  }

  test("reads another role claim", () => {
    process.env.APERIO_OIDC_ROLE_CLAIM = "roles";
    assert.equal(readLoginConfig().roleClaim, "roles");
  });

  for (const key of Object.keys(GOOD).filter((k) => k !== "APERIO_REQUIRE_AUTH")) {
    test(`refuses to start without ${key}`, () => {
      delete process.env[key];
      assert.throws(readLoginConfig, (err) => err.name === "ConfigError" && err.message.includes(key));
    });
  }

  for (const value of ["http://aperio.test", "http://localhost.evil.test", "http://192.168.1.5:3000", "aperio.test", "https//x"]) {
    test(`refuses APERIO_PUBLIC_URL=${value}`, () => {
      process.env.APERIO_PUBLIC_URL = value;
      assert.throws(readLoginConfig, { name: "ConfigError" });
    });
  }

  test("plain http works for localhost only", () => {
    process.env.APERIO_PUBLIC_URL = "http://localhost:31337";
    process.env.APERIO_OIDC_ISSUER = "http://localhost:8080/realms/x";
    assert.equal(readLoginConfig().secure, false);
    process.env.APERIO_OIDC_ISSUER = "http://auth.test/realms/x";
    assert.throws(readLoginConfig, { name: "ConfigError" });
  });

  test("an error never shows the client secret", () => {
    process.env.APERIO_PUBLIC_URL = "http://aperio.test";
    assert.throws(readLoginConfig, (err) => !err.message.includes(GOOD.APERIO_OIDC_CLIENT_SECRET));
  });
});
