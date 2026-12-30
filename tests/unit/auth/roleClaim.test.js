import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { hasRole, keycloakRoleClaim } from "../../../lib/auth/roleClaim.js";

describe("hasRole", () => {
  const cases = [
    ["a top-level array", { roles: ["a", "aperio-user"] }, "roles", true],
    ["a top-level string", { roles: "aperio-user" }, "roles", true],
    ["a dot path", { realm_access: { roles: ["aperio-user"] } }, "realm_access.roles", true],
    ["Keycloak client roles", { resource_access: { "aperio-web": { roles: ["aperio-user"] } } }, keycloakRoleClaim("aperio-web"), true],
    ["a client ID with dots", { resource_access: { "aperio.web": { roles: ["aperio-user"] } } }, keycloakRoleClaim("aperio.web"), true],
    ["a namespaced claim", { "https://aperio.test/roles": ["aperio-user"] }, "https://aperio.test/roles", true],
    ["another role", { roles: ["viewer"] }, "roles", false],
    ["a role name only inside a longer string", { roles: "not-aperio-user" }, "roles", false],
    ["a missing claim", { groups: ["aperio-user"] }, "roles", false],
    ["a path through a non-object", { realm_access: "aperio-user" }, "realm_access.roles", false],
    ["an inherited property", {}, "constructor", false],
  ];
  for (const [name, claims, path, expected] of cases) {
    test(`${name}: ${expected}`, () => assert.equal(hasRole(claims, path, "aperio-user"), expected));
  }
});
