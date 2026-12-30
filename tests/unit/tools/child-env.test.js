import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { scriptChildEnv } from "../../../mcp/tools/shell/childEnv.js";

const parent = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/u",
  LANG: "en_US.UTF-8",
  LC_ALL: "en_US.UTF-8",
  TMPDIR: "/tmp/x",
  TZ: "Europe/Sofia",
  ANTHROPIC_API_KEY: "sk-ant-secret",
  DEEPSEEK_API_KEY: "ds-secret",
  GEMINI_API_KEY: "gm-secret",
  VOYAGE_API_KEY: "vo-secret",
  GITHUB_TOKEN: "gh-secret",
  APERIO_AUTH_TOKEN: "auth-secret",
  APERIO_SESSION_SECRET: "sess-secret",
  DATABASE_URL: "postgres://u:p@h/db",
  PGPASSWORD: "pg-secret",
  OPENAI_API_KEY: "oa-secret",
  AWS_SECRET_ACCESS_KEY: "aws-secret",
  NODE_OPTIONS: "--require /tmp/evil.js",
  UNDEFINED_ONE: undefined,
};

describe("scriptChildEnv", () => {
  test("keeps only the variables a program needs to run", () => {
    const env = scriptChildEnv(parent);
    assert.deepEqual(
      Object.keys(env).sort(),
      ["APERIO_AGENT_RUN", "HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "TZ"],
    );
  });

  test("no secret value reaches the child", () => {
    const values = Object.values(scriptChildEnv(parent)).join("\n");
    for (const secret of ["sk-ant-secret", "ds-secret", "gm-secret", "vo-secret", "gh-secret", "auth-secret", "sess-secret", "postgres://", "pg-secret", "oa-secret", "aws-secret", "evil.js"]) {
      assert.ok(!values.includes(secret), secret);
    }
  });

  test("marks the child as an agent run", () => {
    assert.equal(scriptChildEnv({}).APERIO_AGENT_RUN, "1");
  });

  test("keeps Windows variables in their own letter case", () => {
    const env = scriptChildEnv({ Path: "C:\\Windows", SystemRoot: "C:\\Windows", ComSpec: "cmd.exe", PATHEXT: ".EXE", USERPROFILE: "C:\\Users\\u", APPDATA: "a", LOCALAPPDATA: "l", TEMP: "t", TMP: "t", windir: "C:\\Windows", API_KEY: "x" });
    assert.deepEqual(
      Object.keys(env).sort(),
      ["APERIO_AGENT_RUN", "APPDATA", "ComSpec", "LOCALAPPDATA", "PATHEXT", "Path", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "windir"],
    );
  });

  test("keeps a corporate CA bundle so TLS still works", () => {
    const env = scriptChildEnv({ NODE_EXTRA_CA_CERTS: "/ca.pem", SSL_CERT_FILE: "/ca.pem", SSL_CERT_DIR: "/certs" });
    assert.equal(env.NODE_EXTRA_CA_CERTS, "/ca.pem");
    assert.equal(env.SSL_CERT_FILE, "/ca.pem");
    assert.equal(env.SSL_CERT_DIR, "/certs");
  });

  test("does not change the parent environment", () => {
    const copy = { ...parent };
    scriptChildEnv(parent);
    assert.deepEqual(parent, copy);
  });

  test("reads process.env when called with no argument", () => {
    const saved = process.env.CHILD_ENV_TEST_API_KEY;
    process.env.CHILD_ENV_TEST_API_KEY = "x";
    try {
      const env = scriptChildEnv();
      assert.equal(env.PATH, process.env.PATH);
      assert.equal(env.CHILD_ENV_TEST_API_KEY, undefined);
    } finally {
      if (saved === undefined) delete process.env.CHILD_ENV_TEST_API_KEY; else process.env.CHILD_ENV_TEST_API_KEY = saved;
    }
  });
});
