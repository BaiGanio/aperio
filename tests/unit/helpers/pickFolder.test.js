import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { pickFolder } from "../../../lib/helpers/pickFolder.js";

const failing = (error) => async () => { throw Object.assign(new Error("failed"), error); };

describe("native folder dialog", () => {
  test("gives the chosen folder on each system", async () => {
    assert.equal(await pickFolder({ platform: "darwin", run: async () => ({ stdout: "/Users/me/docs/\n" }) }), "/Users/me/docs");
    assert.equal(await pickFolder({ platform: "linux", run: async () => ({ stdout: "/home/me\n" }) }), "/home/me");
    assert.equal(await pickFolder({ platform: "win32", run: async () => ({ stdout: "C:\\docs\r\n" }) }), "C:\\docs");
  });

  test("gives null when the person closes it", async () => {
    assert.equal(await pickFolder({ platform: "darwin", run: failing({ code: 1, stderr: "User canceled. (-128)" }) }), null);
    assert.equal(await pickFolder({ platform: "linux", run: failing({ code: 1 }) }), null);
    assert.equal(await pickFolder({ platform: "win32", run: async () => ({ stdout: "" }) }), null);
  });

  test("tries kdialog when zenity is missing, and says so when both are", async () => {
    const calls = [];
    const run = async (cmd) => {
      calls.push(cmd.split(" ")[0]);
      if (calls.length === 1) throw Object.assign(new Error("not found"), { code: 127 });
      return { stdout: "/home/me\n" };
    };
    assert.equal(await pickFolder({ platform: "linux", run }), "/home/me");
    assert.deepEqual(calls, ["zenity", "kdialog"]);
    await assert.rejects(pickFolder({ platform: "linux", run: failing({ code: 127 }) }), { status: 501 });
  });

  test("other errors are not hidden", async () => {
    await assert.rejects(pickFolder({ platform: "darwin", run: failing({ code: 1, stderr: "broken" }) }), /failed/);
    await assert.rejects(pickFolder({ platform: "sunos" }), /Unsupported platform/);
  });
});
