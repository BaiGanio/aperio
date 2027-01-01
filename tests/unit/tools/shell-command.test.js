import "#require-box";
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { runWithPaths } from "../../../lib/routes/paths.js";
import { looksLikePath, parsePipeline, validateCommand } from "../../../mcp/tools/shell/command.js";

const root = mkdtempSync(join(tmpdir(), "aperio-command-"));
const inside = join(root, "allowed");
const own = join(inside, "own.txt");
const secret = join(root, "outside", "private.txt");
mkdirSync(inside);
mkdirSync(join(root, "outside"));
for (const file of [own, secret]) writeFileSync(file, "x");
after(() => rmSync(root, { recursive: true, force: true }));

const check = (program, ...args) => runWithPaths([inside], [inside], null, () => validateCommand(program, args, inside));
const words = (command, windows) => parsePipeline(command, { windows }).pipeline?.[0];

describe("paths in a shell command", () => {
  for (const [name, quote] of [["no quotes", ""], ["double quotes", '"'], ["single quotes", "'"]]) {
    test(`a path of this computer stays whole with ${name}`, () => {
      assert.deepEqual(words(`cat ${quote}${secret}${quote}`), ["cat", secret]);
    });
  }

  for (const program of ["cat", "ls", "grep", "node", "python3", "find", "pdftoppm"]) {
    test(`${program} cannot use a file outside the allowed folders`, async () => {
      assert.match(await check(program, secret), /not in an allowed/);
      assert.match(await check(program, relative(inside, secret)), /not in an allowed/);
      assert.equal(await check(program, own), null);
    });
  }

  test("git cannot reach a folder outside, and can use one inside", async () => {
    assert.match(await check("git", "push", join(root, "outside"), "main"), /not in an allowed/);
    assert.match(await check("git", "add", secret), /not in an allowed/);
    assert.equal(await check("git", "push", join(inside, "remote.git"), "main"), null);
  });

  test("a colon before the first slash is another computer, not a folder", async () => {
    for (const target of ["evil.test:o/r", "me@evil.test:o/r", "evil.test:r"]) {
      assert.match(await check("git", "push", target, "main"), /must be a local filesystem path/, target);
      assert.match(await check("git", "clone", target, "copy"), /must be a local filesystem path/, target);
    }
  });
});

describe("paths and programs inside options", () => {
  const outside = relative(inside, secret);

  for (const [program, ...args] of [
    ["grep", `--file=${secret}`, "own.txt"],
    ["grep", `-f${secret}`, "own.txt"],
    ["grep", `-rf${secret}`, "own.txt"],
    ["grep", `-rf${outside}`, "own.txt"],
    ["rg", `--ignore-file=${secret}`, "x"],
    ["node", `--env-file=${secret}`, "own.js"],
    ["node", `--require=${secret}`, "own.js"],
    ["python3", `-X${secret}`, "own.py"],
    ["git", "diff", "--no-index", secret, "own.txt"],
    ["git", "diff", secret, "own.txt"],
    ["git", "blame", `--contents=${secret}`, "own.txt"],
    ["git", "blame", "--contents", secret, "own.txt"],
    ["git", `--git-dir=${join(root, "outside")}`, "log"],
    ["git", "commit", `--file=${secret}`],
    ["git", "commit", `-F${secret}`],
    ["pdftoppm", "-r", "100", "own.pdf", join(root, "outside", "page")],
  ]) {
    const shown = args.map((arg) => arg.replace(secret, "<outside>").replace(outside, "<../outside>").replace(root, "<root>")).join(" ");
    test(`refuses ${program} ${shown}`, async () => assert.match(String(await check(program, ...args)), /not in an allowed/));
  }

  for (const [program, ...args] of [
    ["rg", "--pre=touch", "x", "."],
    ["rg", "--pre", "touch", "x", "."],
    ["rg", "--hostname-bin=touch", "x", "."],
    ["wc", "--files0-from=own.txt"],
    ["wc", "--files0=own.txt"],
    ["find", ".", "-fprint0", "own.txt"],
    ["find", "-files0-from", "own.txt"],
    ["git", "fetch", "--upload-pa=touch", "./r"],
    ["git", "push", "--e=touch", "./r", "main"],
    ["git", "push", "--rece=touch", "./r", "main"],
    ["git", "fetch", "--multiple", "./r", "evil.test:o/r"],
    ["git", "log", "--output=own.txt"],
    ["git", "diff", "--outp", "own.txt"],
    ["node", "--import=data:text/javascript,1"],
    ["node", "--import", "data:text/javascript,1"],
    ["node", "--test-reporter=data:text/javascript,1", "own.js"],
    ["python3", "-cprint(1)"],
    ["python3", "-Ic", "print(1)"],
    ["python3", "-W", "ignore", "-c", "print(1)"],
  ]) {
    test(`refuses ${program} ${args.join(" ")}`, async () => assert.match(String(await check(program, ...args)), /not allowed/));
  }

  for (const [program, ...args] of [
    ["grep", `--file=${own}`, "own.txt"],
    ["grep", "-rn", "--include=src/*.js", "word", "."],
    ["rg", "--glob=!dist/**", "--pretty", "word"],
    ["head", "-5", "own.txt"],
    ["git", "log", "--oneline", "--since=2026/01/01", "--pretty=format:%h/%s", "origin/master"],
    ["git", "diff", "HEAD~1", "--", "src/a.js"],
    ["git", "show", "--color", "HEAD:src/a.js"],
    ["git", "commit", "-m", "fix: a/b"],
    ["node", "--test", "own.js", "https://example.test/a"],
    ["node", "--import=./own.js", "own.js"],
    ["python3", "own.py", "-c", "config"],
    ["python3", "-m", "pytest", "-c", "own.cfg"],
    ["pdftoppm", "-r", "100", own.replace(/txt$/, "pdf"), join(inside, "page")],
  ]) {
    test(`still allows ${program} ${args.join(" ").replaceAll(inside, "<inside>")}`, async () => assert.equal(await check(program, ...args), null));
  }
});

describe("Windows paths", () => {
  test("a backslash belongs to the path, and only escapes a double quote", () => {
    assert.deepEqual(words("cat C:\\work\\a.txt", true), ["cat", "C:\\work\\a.txt"]);
    assert.deepEqual(words('cat "C:\\my work\\a.txt"', true), ["cat", "C:\\my work\\a.txt"]);
    assert.deepEqual(words("cat \\\\server\\share\\a.txt", true), ["cat", "\\\\server\\share\\a.txt"]);
    assert.deepEqual(words('git commit -m "say \\"hi\\""', true), ["git", "commit", "-m", 'say "hi"']);
  });

  test("on other systems a backslash still escapes the next sign", () => {
    assert.deepEqual(words("cat my\\ file.txt", false), ["cat", "my file.txt"]);
  });

  test("operators stay forbidden", () => {
    for (const command of ["cat a > b", "cat a && cat b", "cat a; cat b", "cat \\; b", "cat $(x)"]) assert.ok(parsePipeline(command, { windows: true }).error, command);
  });

  test("every form of a Windows path is seen as a path", () => {
    for (const value of ["C:\\a.txt", "c:a.txt", "..\\a.txt", "\\\\server\\share", "\\a.txt", "a/b", "~\\a"]) assert.equal(looksLikePath(value, true), true, value);
    for (const value of ["main", "a.txt", "HEAD:x"]) assert.equal(looksLikePath(value, true), false, value);
  });
});
