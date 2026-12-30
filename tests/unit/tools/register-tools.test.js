import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { registerTools, noteEditFields } from "../../../mcp/tools/shared/register.js";

function fakeServer() {
  const calls = [];
  return { calls, registerTool: (name, meta, handler) => calls.push({ name, meta, handler }) };
}

const TOOLS = [
  { name: "a_tool", description: "A", schema: { x: z.string() }, getHandler: (h) => h.a },
  { name: "b_tool", description: "B", schema: {}, getHandler: (h) => h.b },
];
const handlers = { a: () => "A", b: () => "B" };

describe("registerTools", () => {
  test("registers each tool with its description, zod object schema and handler", () => {
    const server = fakeServer();
    registerTools(server, TOOLS, handlers);
    assert.deepEqual(server.calls.map(c => c.name), ["a_tool", "b_tool"]);
    assert.equal(server.calls[0].meta.description, "A");
    assert.equal(server.calls[0].handler, handlers.a);
    assert.deepEqual(server.calls[0].meta.inputSchema.parse({ x: "1", extra: 2 }), { x: "1" });
  });

  test("passthrough keeps unknown argument keys for the handler to normalize", () => {
    const server = fakeServer();
    registerTools(server, TOOLS, handlers, { passthrough: true });
    assert.deepEqual(server.calls[0].meta.inputSchema.parse({ x: "1", extra: 2 }), { x: "1", extra: 2 });
  });
});

describe("noteEditFields", () => {
  test("all fields are optional and importance is 1-5", () => {
    const schema = z.object(noteEditFields());
    assert.deepEqual(schema.parse({}), {});
    assert.throws(() => schema.parse({ importance: 6 }));
  });
});
