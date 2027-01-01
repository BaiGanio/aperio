import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boxedCommand, boxEnv, boxProfile, parseBlocked } from "../../../scripts/test-box.js";

const command = { file: "/bin/node", args: ["--test", "a.test.js"], root: "/repo", tag: "box-1", tmp: "/private/tmp-x", home: "/Users/me" };

const onlyMac = { skip: process.platform === "win32" && "the test box is only for macOS" };

describe("test box", () => {
  test("on macOS the tests start inside sandbox-exec", () => {
    const { file, args } = boxedCommand({ ...command, platform: "darwin" });
    assert.equal(file, "/usr/bin/sandbox-exec");
    assert.deepEqual(args.slice(2), ["/bin/node", "--test", "a.test.js"]);
  });

  test("on other systems the command does not change", () => {
    assert.deepEqual(boxedCommand({ ...command, platform: "linux" }), { file: command.file, args: command.args });
  });

  test("only temp and test result folders are writable", onlyMac, () => {
    const { args } = boxedCommand({ ...command, platform: "darwin" });
    const allowed = args[1].split("\n").find((line) => line.startsWith("(allow file-write*"));
    assert.deepEqual([...allowed.matchAll(/subpath "([^"]+)"/g)].map((m) => m[1]),
      ["/private/tmp-x", "/private/tmp", "/repo/coverage", "/repo/tests/results", "/dev"]);
  });

  test("the internet, LibreOffice, Parallels and Docker are blocked", () => {
    const profile = boxProfile({ writable: ["/t"], tag: "box-1", fakePrograms: "/repo/tests/bin", home: "/Users/me", root: "/repo", node: "/bin/node" });
    assert.match(profile, /\(deny network-outbound /);
    for (const name of ["LibreOffice.app", "Parallels Desktop.app", "soffice", "prlctl", "docker"]) assert.ok(profile.includes(name), name);
    assert.ok(profile.indexOf('(allow process-exec (subpath "/repo/tests/bin"))') > profile.indexOf("(deny process-exec"));
  });

  test("the home folder is closed, except the repo and the Node folder", onlyMac, () => {
    const profile = boxProfile({
      writable: ["/t"], tag: "box-1", fakePrograms: "/Users/me/repo/tests/bin",
      home: "/Users/me", root: "/Users/me/repo", node: "/Users/me/.nvm/v26/bin/node",
    });
    const lines = profile.split("\n");
    const closed = lines.findIndex((line) => line.startsWith('(deny file-read* (subpath "/Users/me")'));
    const opened = lines.findIndex((line) => line.startsWith("(allow file-read* "));
    assert.ok(closed >= 0 && opened > closed);
    assert.deepEqual([...lines[opened].matchAll(/subpath "([^"]+)"/g)].map((m) => m[1]), ["/Users/me/repo", "/t", "/Users/me/.nvm/v26"]);
  });

  test("a Node program in ~/bin does not open the home folder", () => {
    const profile = boxProfile({
      writable: ["/t"], tag: "box-1", fakePrograms: "/Users/me/repo/tests/bin",
      home: "/Users/me", root: "/Users/me/repo", node: "/Users/me/bin/node",
    });
    assert.doesNotMatch(profile, /\(allow file-read\* .*subpath "\/Users\/me"/);
    assert.match(profile, /\(allow file-read\* .*literal "\/Users\/me\/bin\/node"/);
  });

  test("private files inside the repo stay closed", onlyMac, () => {
    const lines = boxedCommand({ ...command, platform: "darwin" }).args[1].split("\n");
    const opened = lines.findIndex((line) => line.startsWith("(allow file-read* "));
    const closed = lines.slice(opened).filter((line) => line.startsWith("(deny file-read-data")).join("\n");
    for (const name of [".env", ".sqlite", "var", "trash"]) assert.ok(closed.includes(`"/repo/${name}"`), name);
  });

  test("the tests get an empty home and no programs from the real one", onlyMac, () => {
    const env = boxEnv({
      env: { PATH: "/Users/me/.local/bin:~/.dotnet/tools:/usr/bin", HOME: "/Users/me", KEEP: "1" },
      root: "/repo", node: "/opt/node/bin/node", fakeHome: "/t/home", home: "/Users/me",
    });
    assert.deepEqual(env, { PATH: "/repo/tests/bin:/opt/node/bin:/usr/bin", HOME: "/t/home", KEEP: "1" });
  });

  test("no npm script starts the tests outside the box", () => {
    const { scripts } = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
    const direct = Object.entries(scripts).filter(([, script]) => /node --test/.test(script)).map(([name]) => name);
    assert.deepEqual(direct, []);
    const real = Object.entries(scripts).filter(([, script]) => /--real-system/.test(script)).map(([name]) => name);
    assert.deepEqual(real, ["test:system"]);
  });

  test("the report counts repeats and ignores other tags", () => {
    const line = (eventMessage) => JSON.stringify({ eventMessage });
    const text = [
      line("Sandbox: node(12) deny(1) file-write-create /repo/x\nbox-1"),
      line("2 duplicate reports for Sandbox: node(13) deny(1) file-write-create /repo/x\nbox-1"),
      line("Sandbox: git(14) deny(1) file-write-create /repo/.git/index.lock\nbox-1"),
      line("Sandbox: node(15) deny(1) file-write-create /repo/y\nbox-2"),
      "not json",
    ].join("\n");
    assert.deepEqual(parseBlocked(text, "box-1"), [
      { what: "node file-write-create /repo/x", times: 3 },
      { what: "git file-write-create /repo/.git/index.lock", times: 1 },
    ]);
  });
});
