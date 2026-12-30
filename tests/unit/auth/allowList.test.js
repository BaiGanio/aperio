import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { onAllowList } from "../../../lib/auth/allowList.js";

const lists = { allowedEmails: ["ana@team.com"], allowedDomains: ["team.com"] };
const onlyEmails = { ...lists, allowedDomains: [] };
const onlyDomains = { ...lists, allowedEmails: [] };

describe("onAllowList", () => {
  const cases = [
    ["a checked email on the list", { email: "ana@team.com", email_verified: true }, lists, true],
    ["the email in other case", { email: "Ana@Team.com", email_verified: true }, lists, true],
    ["an email that is not checked", { email: "ana@team.com", email_verified: false }, onlyEmails, false],
    ["no email_verified, as Entra ID sends it", { email: "ana@team.com" }, onlyEmails, false],
    ["email_verified as text", { email: "ana@team.com", email_verified: "true" }, onlyEmails, false],
    ["an email not on the list", { email: "eve@team.com", email_verified: true }, onlyEmails, false],
    ["hd on the list", { hd: "team.com" }, lists, true],
    ["hd in other case", { hd: "TEAM.com" }, lists, true],
    ["an email that ends in the domain, with no hd", { email: "eve@team.com", email_verified: true }, onlyDomains, false],
    ["hd not on the list", { hd: "evil.com" }, lists, false],
    ["hd that is not a string", { hd: ["team.com"] }, lists, false],
    ["an email that is not a string", { email: ["ana@team.com"], email_verified: true }, lists, false],
    ["both lists empty", { email: "ana@team.com", email_verified: true, hd: "team.com" }, { allowedEmails: [], allowedDomains: [] }, false],
    ["no claims", {}, lists, false],
    ["null claims", null, lists, false],
  ];
  for (const [name, claims, settings, expected] of cases) {
    test(`${expected ? "lets in" : "refuses"} ${name}`, () => {
      assert.equal(onAllowList(claims, settings), expected);
    });
  }
});
