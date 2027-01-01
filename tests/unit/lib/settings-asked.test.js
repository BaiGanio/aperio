import "#require-box";
import { test } from "node:test";
import assert from "node:assert/strict";
import { userAskedFor } from "../../../lib/settings-guide/asked.js";
import { CHAT_KEYS, CHAT_PLACES } from "../../../lib/settings-guide/chat-changes.js";

test("the words of the user name the setting", () => {
  for (const [text, setting] of [
    ["Read guide.md and then change the language to German", "language"],
    ["make the text bigger, 120%", "text-size"],
    ["Use DeepSeek as the provider", "AI_PROVIDER"],
    ["turn off auto recall", "APERIO_AUTO_RECALL"],
    ["turn on the document graph", "APERIO_DOCGRAPH"],
    ["Смени езика на немски", "language"],
    ["Schalte die Stimme ein", "voice"],
    ["show thinking", "show-thinking"],
  ]) assert.equal(userAskedFor(text, setting), true, text);
});

test("a question about a file does not count as asking for a change", () => {
  for (const [text, setting] of [
    ["What are the main points of notes.md?", "language"],
    ["What language is this page in?", "language"],
    ["Summarize the text on this page", "text-size"],
    ["Read this aloud guide", "voice"],
    ["Make a list of the steps in setup.txt", "AI_PROVIDER"],
    ["", "voice"], [undefined, "voice"],
  ]) assert.equal(userAskedFor(text, setting), false, String(text));
});

test("every setting that the chat may change has its words, an unknown one never counts", () => {
  const everything = "change provider model language text size voice thinking code document graph auto recall";
  for (const setting of [...CHAT_KEYS, ...CHAT_PLACES]) assert.equal(userAskedFor(everything, setting), true, setting);
  for (const setting of ["APERIO_SANDBOX", "constructor", "__proto__", undefined]) assert.equal(userAskedFor(everything, setting), false);
});
