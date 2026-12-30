import "#require-box";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { columns, setTerminalOutput, write } from "../../../lib/utils/terminalOutput.js";
import { printMemories, printQ } from "../../../lib/utils/chat-utils.js";
import { printHelp } from "../../../lib/terminal/ui.js";

function fakeStdout(props = {}) {
  const chunks = [];
  return { ...props, write: (text) => { chunks.push(text); return true; }, text: () => chunks.join("") };
}

afterEach(() => setTerminalOutput(null));

describe("terminal output", () => {
  test("text and width come from the stream that was set", () => {
    const stdout = fakeStdout({ columns: 42 });
    setTerminalOutput(stdout);
    write("hello");
    assert.equal(stdout.text(), "hello");
    assert.equal(columns(), 42);
  });

  test("a stream with no width counts as 80 columns", () => {
    setTerminalOutput(fakeStdout());
    assert.equal(columns(), 80);
  });

  test("the prompt, the memory list and the help use the same stream", (t) => {
    const real = t.mock.method(process.stdout, "write", () => true);
    const stdout = fakeStdout({ columns: 120 });
    setTerminalOutput(stdout);
    printQ();
    printMemories([{ title: "Tea", content: "green", importance: 3 }]);
    printHelp();
    const realCalls = real.mock.callCount();
    real.mock.restore();
    assert.equal(realCalls, 0);
    for (const part of ["You:", "Tea", "/attach"]) assert.ok(stdout.text().includes(part), part);
  });
});
