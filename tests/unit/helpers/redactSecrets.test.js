// tests/lib/helpers/redactSecrets.test.js
// PRIVACY-01 — secret scrubbing before cloud egress.

import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { redactSecrets, redactMessages, hasSecret } from "../../../lib/helpers/redactSecrets.js";

describe("redactSecrets", () => {
  test("redacts an Anthropic-style key", () => {
    const out = redactSecrets("key is sk-ant-api03-AAAABBBBCCCCDDDDEEEEFFFF here");
    assert.match(out, /\[REDACTED:api-key\]/);
    assert.doesNotMatch(out, /sk-ant-api03/);
  });

  test("redacts a GitHub token", () => {
    const out = redactSecrets("ghp_" + "a".repeat(36));
    assert.equal(out, "[REDACTED:github-token]");
  });

  test("redacts an AWS access key id", () => {
    assert.equal(redactSecrets("AKIAIOSFODNN7EXAMPLE"), "[REDACTED:aws-key]");
  });

  test("redacts a Google API key", () => {
    const out = redactSecrets("AIza" + "b".repeat(35));
    assert.equal(out, "[REDACTED:google-key]");
  });

  test("redacts a JWT", () => {
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    assert.equal(redactSecrets(jwt), "[REDACTED:jwt]");
  });

  test("redacts a PEM private key block", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc123\n-----END RSA PRIVATE KEY-----";
    assert.equal(redactSecrets(pem), "[REDACTED:private-key]");
  });

  test("redacts the password in a postgres URI but keeps the rest", () => {
    const out = redactSecrets("DATABASE_URL=postgresql://aperio:s3cr3tPass@db.host:5432/aperio");
    assert.match(out, /postgresql:\/\/aperio:\[REDACTED:uri-password\]@db\.host/);
  });

  test("redacts an assigned secret value", () => {
    const out = redactSecrets('api_key="abcdef123456"');
    assert.match(out, /api_key.*\[REDACTED:assigned-secret\]/);
    assert.doesNotMatch(out, /abcdef123456/);
  });

  test("leaves ordinary prose untouched", () => {
    const prose = "The quick brown fox writes a function to summarize the document.";
    assert.equal(redactSecrets(prose), prose);
  });

  test("non-string input passes through", () => {
    assert.equal(redactSecrets(null), null);
    assert.equal(redactSecrets(42), 42);
  });
});

describe("redactMessages", () => {
  test("scrubs string content", () => {
    const out = redactMessages([{ role: "user", content: "token ghp_" + "a".repeat(36) }]);
    assert.equal(out[0].content, "token [REDACTED:github-token]");
  });

  test("scrubs text blocks, preserves non-text structure", () => {
    const msgs = [{
      role: "user",
      content: [
        { type: "text", text: "AKIAIOSFODNN7EXAMPLE" },
        { type: "tool_result", tool_use_id: "x", is_error: false },
      ],
    }];
    const out = redactMessages(msgs);
    assert.equal(out[0].content[0].text, "[REDACTED:aws-key]");
    assert.deepEqual(out[0].content[1], { type: "tool_result", tool_use_id: "x", is_error: false });
  });

  test("scrubs a secret in a tool_result block's content field", () => {
    const msgs = [{
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "1", content: "api_key=sk-abc" + "d".repeat(20) }],
    }];
    const out = redactMessages(msgs);
    assert.match(out[0].content[0].content, /\[REDACTED:(assigned-secret|api-key)\]/);
    assert.doesNotMatch(out[0].content[0].content, /sk-abc/);
  });

  test("scrubs a secret inside a tool_result's nested content array (image bridge shape)", () => {
    const msgs = [{
      role: "user",
      content: [{
        type: "tool_result",
        tool_use_id: "2",
        content: [
          { type: "text", text: "token ghp_" + "a".repeat(36) },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "not-a-secret" } },
        ],
      }],
    }];
    const out = redactMessages(msgs);
    assert.equal(out[0].content[0].content[0].text, "token [REDACTED:github-token]");
    assert.equal(out[0].content[0].content[1].source.data, "not-a-secret");
  });

  test("does not mutate the input", () => {
    const msgs = [{ role: "user", content: "AKIAIOSFODNN7EXAMPLE" }];
    redactMessages(msgs);
    assert.equal(msgs[0].content, "AKIAIOSFODNN7EXAMPLE");
  });
});

describe("hasSecret: true", () => {
  const YES = [
    ["OpenAI-style key", "my key is sk-proj-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c"],
    ["Anthropic-style key", "use sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv"],
    ["GitHub token", "token ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8 for CI"],
    ["GitHub fine-grained token", "use github_pat_11ABCDEFG0123456789_abcdefghij for CI"],
    ["AWS access key id", "AWS key AKIAIOSFODNN7EXAMPLE for backups"],
    ["PEM header", "-----BEGIN OPENSSH PRIVATE KEY----- b3BlbnNz"],
    ["RSA PEM header", "-----BEGIN RSA PRIVATE KEY-----"],
    ["password: value", "the staging DB password: Hunter2-staging!"],
    ["token: value", "token: abc123"],
    ["pwd=value", "pwd=s3cr3t"],
    ["hex run of 32", "id 7f3e9a1c2b4d6e8f0a1b2c3d4e5f6a7b here"],
    ["a full 40-char git SHA is a hex run too (accepted cost)", "commit 0810db84a1b2c3d4e5f60718293a4b5c6d7e8f90"],
    ["base64 run of 32+", "blob QWxhZGRpbjpvcGVuIHNlc2FtZQ0KQWxhZGRpbjpvcGVu"],
    ["JWT", "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlX2hlcmU"],
    ["URI password", "postgres://app:Sup3rS3cret@db.internal:5432/app"],
    ["Google API key", "AIza" + "B".repeat(35)],
    ["Slack token", "xoxb-1234567890-abcdefghij"],
  ];
  for (const [name, text] of YES) {
    test(name, () => assert.equal(hasSecret(text), true));
  }
});

describe("hasSecret: false", () => {
  const NO = [
    ["plain fact", "My dentist is Dr. Ivanova."],
    ["a port", "The staging port is 8443."],
    ["a host name", "The VPN gateway is vpn2.example.net."],
    ["a URL with a path", "The doc is at https://www.notion.so/team/nimbus-architecture-overview"],
    ["a UUID (hex runs split by dashes)", "Row 123e4567-e89b-12d3-a456-426614174000 is the bad one."],
    ["a short git SHA", "The fix is in 0810db84."],
    ['"password" with no value', "The password reset is on Mondays."],
    ['"token" in prose', "The token budget is 800."],
    ["a long normal word", "Supercalifragilisticexpialidocious is long."],
    ["an invoice number", "The invoice number starts with INV-2026."],
  ];
  for (const [name, text] of NO) {
    test(name, () => assert.equal(hasSecret(text), false));
  }
  test("non-text input", () => {
    for (const x of [null, undefined, 42, {}]) assert.equal(hasSecret(x), false);
  });
});

describe("cloud redaction stays narrower than the save check", () => {
  test("a git SHA and a base64 blob pass through redactSecrets unchanged", () => {
    const text = "commit 0810db84a1b2c3d4e5f60718293a4b5c6d7e8f90 blob QWxhZGRpbjpvcGVuIHNlc2FtZQ0KQWxhZGRpbjpvcGVu";
    assert.equal(redactSecrets(text), text);
  });
});
