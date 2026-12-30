import "#require-box";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { CLIENT_TYPES, parseClientFrame } from "../../../../lib/emitters/handlers/ws/schema.js";
import { wsMaxPayloadBytes } from "../../../../lib/helpers/attachmentLimits.js";
import { collectInboundTypes } from "../../../helpers/protocolInventory.js";

const SECRET = "sk-SECRET-do-not-echo-1234";
const DEFAULT_MAX_FRAME_BYTES = wsMaxPayloadBytes();

const CLIENT_SAMPLES = Object.freeze({
  init: { type: "init", lang: "en" },
  set_lang: { type: "set_lang", lang: "bg" },
  set_paths: { type: "set_paths", paths: ["/home/u/notes"] },
  chat: {
    type: "chat", text: "hello", turnId: "t-1",
    attachments: [{ name: "a.png", type: "image/png", data: "AAAA" }],
    roundtable: false, interrupted: false, forcedSkills: ["pdf"],
  },
  stop: { type: "stop", turnId: "t-1" },
  get_memories: { type: "get_memories" },
  get_self_memories: { type: "get_self_memories" },
  delete_memory: { type: "delete_memory", id: "a1b2" },
  summarize: { type: "summarize" },
  save_summary: { type: "save_summary", accepted: true },
  discuss_start: { type: "discuss_start" },
  discuss_confirm: { type: "discuss_confirm", accepted: true },
  handoff: { type: "handoff", focus: "the auth bug" },
  branch_conversation: { type: "branch_conversation" },
  save_suggestions: { type: "save_suggestions", items: [{ text: "The user likes tea." }] },
  save_workflow: { type: "save_workflow", title: "add-notes", request: "Write todo.md", steps: ["write_file todo.md"] },
  confirm_action: { type: "confirm_action", token: "wr_abc123", tool: "write_file", choice: "once" },
  sandbox_net_answer: { type: "sandbox_net_answer", id: "net_0123456789ab", choice: "always" },
  interrupt_decision: { type: "interrupt_decision", id: "wr_abc123", decision: "edit", editedArguments: { path: "/x" }, response: "ok" },
  restore_session: { type: "restore_session", id: "2026-12-08-abc" },
  resume_session: { type: "resume_session", id: "2026-12-08-abc" },
  switch_model: { type: "switch_model", provider: "anthropic", model: "claude-opus-5-5", history: "keep" },
});

const frame = (obj) => JSON.stringify(obj);
const wrongKindValue = (kind) => (kind === "string" ? 42 : "not-a-" + kind);
const fail = (r) => { assert.equal(r.ok, false, "expected a reject"); return r.error; };

describe("type list", () => {
  test("every message type the handler switch accepts has a schema entry, and no more", () => {
    assert.deepEqual(Object.keys(CLIENT_TYPES).sort(), [...collectInboundTypes()].sort());
  });

  test("the samples cover every type", () => {
    assert.deepEqual(Object.keys(CLIENT_SAMPLES).sort(), Object.keys(CLIENT_TYPES).sort());
  });

  test("the tables are frozen", () => {
    assert.ok(Object.isFrozen(CLIENT_TYPES));
    for (const fields of Object.values(CLIENT_TYPES)) {
      assert.ok(Object.isFrozen(fields));
      for (const spec of Object.values(fields)) assert.ok(Object.isFrozen(spec));
    }
  });

  test("every string and array field has a max, except the ones the frame cap bounds", () => {
    const frameBound = new Set(["chat.text", "set_paths.paths"]);
    for (const [type, fields] of Object.entries(CLIENT_TYPES)) {
      for (const [name, spec] of Object.entries(fields)) {
        if (frameBound.has(`${type}.${name}`)) continue;
        if (spec.kind === "string" || spec.kind === "array") {
          assert.ok(Number.isInteger(spec.max) && spec.max > 0, `${type}.${name} has a max`);
        }
      }
    }
  });

  test("turnId is at most 128 chars wherever it appears", () => {
    for (const fields of Object.values(CLIENT_TYPES)) {
      if (fields.turnId) assert.equal(fields.turnId.max, 128);
    }
  });
});

describe("parseClientFrame: valid frames", () => {
  for (const [type, sample] of Object.entries(CLIENT_SAMPLES)) {
    test(`${type}: a valid sample is ok and msg equals the sample`, () => {
      const r = parseClientFrame(frame(sample));
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual({ ...r.msg }, sample);
    });
  }

  test("a Buffer frame is accepted like a string", () => {
    assert.equal(parseClientFrame(Buffer.from(frame(CLIENT_SAMPLES.chat))).ok, true);
  });

  test("the shapes the v1 web UI and terminal send today are ok", () => {
    const sent = [
      { type: "chat", text: "hi", attachments: [], roundtable: false, interrupted: false, forcedSkills: [] },
      { type: "chat", text: "hi" },
      { type: "chat", text: "hi", roundtable: true },
      { type: "stop" },
      { type: "init", lang: "en" },
      { type: "handoff", focus: null },
      { type: "handoff" },
      { type: "interrupt_decision", id: "wr_a1", decision: "approve" },
      { type: "interrupt_decision", id: "wr_a1", decision: "reject", response: "wrong file" },
    ];
    for (const msg of sent) assert.equal(parseClientFrame(frame(msg)).ok, true, frame(msg));
  });

  test("null in an optional field is read as absent", () => {
    const r = parseClientFrame(frame({ type: "handoff", focus: null }));
    assert.equal(r.ok, true);
    assert.deepEqual({ ...r.msg }, { type: "handoff" });
  });

  test("a field the schema does not list is dropped, not rejected", () => {
    const r = parseClientFrame(frame({ ...CLIENT_SAMPLES.chat, txet: "typo" }));
    assert.equal(r.ok, true);
    assert.equal(Object.hasOwn(r.msg, "txet"), false);
  });
});

describe("parseClientFrame: field checks, driven by CLIENT_TYPES", () => {
  for (const [type, fields] of Object.entries(CLIENT_TYPES)) {
    for (const [name, spec] of Object.entries(fields)) {
      if (spec.required) {
        test(`${type}.${name} missing → missing_field`, () => {
          const rest = { ...CLIENT_SAMPLES[type] };
          delete rest[name];
          const e = fail(parseClientFrame(frame(rest)));
          assert.equal(e.code, "missing_field");
          assert.equal(e.type, type);
          assert.match(e.message, new RegExp(`${type}\\.${name}`));
        });
      }
      test(`${type}.${name} wrong kind → bad_field`, () => {
        const e = fail(parseClientFrame(frame({ ...CLIENT_SAMPLES[type], [name]: wrongKindValue(spec.kind) })));
        assert.equal(e.code, "bad_field");
        assert.match(e.message, new RegExp(`${type}\\.${name}`));
      });
      if (spec.kind === "string" && spec.max) {
        test(`${type}.${name} over its max (${spec.max}) → bad_field`, () => {
          const e = fail(parseClientFrame(frame({ ...CLIENT_SAMPLES[type], [name]: "x".repeat(spec.max + 1) })));
          assert.equal(e.code, "bad_field");
        });
      }
      if (spec.kind === "array" && spec.max) {
        test(`${type}.${name} over its max (${spec.max} items) → bad_field`, () => {
          const item = CLIENT_SAMPLES[type][name][0];
          const e = fail(parseClientFrame(frame({ ...CLIENT_SAMPLES[type], [name]: Array(spec.max + 1).fill(item) })));
          assert.equal(e.code, "bad_field");
        });
      }
      if (spec.kind === "array" && spec.of) {
        test(`${type}.${name} item of the wrong kind → bad_field`, () => {
          const e = fail(parseClientFrame(frame({ ...CLIENT_SAMPLES[type], [name]: [wrongKindValue(spec.of)] })));
          assert.equal(e.code, "bad_field");
          assert.match(e.message, new RegExp(`${type}\\.${name}`));
        });
      }
    }
  }

  test("null in a required field → bad_field (null is not a string)", () => {
    assert.equal(fail(parseClientFrame(frame({ type: "chat", turnId: "t", text: null }))).code, "bad_field");
  });

  test("set_paths with an empty path → bad_field (it was ignored in silence)", () => {
    assert.equal(fail(parseClientFrame(frame({ type: "set_paths", paths: ["  "] }))).code, "bad_field");
  });
});

describe("parseClientFrame: type checks", () => {
  test("unknown type → unknown_type", () => {
    assert.equal(fail(parseClientFrame(frame({ type: "unknown_type_xyz" }))).code, "unknown_type");
  });

  test("inherited names are not types (toString, __proto__, constructor)", () => {
    for (const type of ["toString", "__proto__", "constructor", "hasOwnProperty"]) {
      assert.equal(fail(parseClientFrame(frame({ type }))).code, "unknown_type", type);
    }
  });

  test("a server-only type sent by the client → unknown_type", () => {
    assert.equal(fail(parseClientFrame(frame({ type: "token", text: "x" }))).code, "unknown_type");
  });

  test("missing type, or a type that is not a string → unknown_type", () => {
    assert.equal(fail(parseClientFrame(frame({ text: "hi" }))).code, "unknown_type");
    assert.equal(fail(parseClientFrame(frame({ type: 7 }))).code, "unknown_type");
  });
});

describe("parseClientFrame: shape of the frame", () => {
  test("not valid JSON → bad_json; never throws", () => {
    assert.equal(fail(parseClientFrame(Buffer.from("not { json"))).code, "bad_json");
  });

  test("JSON array, null, number, string, bool → not_object", () => {
    for (const raw of ["[]", '[{"type":"chat"}]', "null", "42", '"chat"', "true"]) {
      assert.equal(fail(parseClientFrame(raw)).code, "not_object", raw);
    }
  });

  test("empty frame → bad_json", () => {
    assert.equal(fail(parseClientFrame("")).code, "bad_json");
  });

  test("a raw value that is not a string or bytes → bad_json, no throw", () => {
    for (const raw of [undefined, null, 42, {}]) {
      assert.doesNotThrow(() => parseClientFrame(raw));
      assert.equal(parseClientFrame(raw).ok, false);
    }
  });

  test("an array of Buffers (a fragmented frame) is read as one frame", () => {
    const text = frame(CLIENT_SAMPLES.stop);
    const r = parseClientFrame([Buffer.from(text.slice(0, 5)), Buffer.from(text.slice(5))]);
    assert.equal(r.ok, true);
  });
});

describe("parseClientFrame: frame cap (checked before JSON.parse)", () => {
  test("a frame over the cap → too_large, JSON.parse not called", (t) => {
    const parse = t.mock.method(JSON, "parse");
    const big = frame({ type: "chat", turnId: "t", text: "x".repeat(DEFAULT_MAX_FRAME_BYTES) });
    assert.equal(fail(parseClientFrame(big)).code, "too_large");
    assert.equal(parse.mock.callCount(), 0);
  });

  test("maxBytes option sets the cap (the server passes the WS payload cap)", () => {
    const f = frame(CLIENT_SAMPLES.stop);
    assert.equal(parseClientFrame(f, { maxBytes: f.length }).ok, true);
    assert.equal(fail(parseClientFrame(f, { maxBytes: f.length - 1 })).code, "too_large");
  });

  test("the cap counts bytes, not chars (multi-byte text)", () => {
    const f = frame({ type: "chat", turnId: "t", text: "é".repeat(100) });
    assert.equal(fail(parseClientFrame(f, { maxBytes: f.length + 10 })).code, "too_large");
  });

  test("a Buffer over the cap → too_large", () => {
    assert.equal(fail(parseClientFrame(Buffer.alloc(11, 0x20), { maxBytes: 10 })).code, "too_large");
  });
});

describe("parseClientFrame: safety", () => {
  test("__proto__, constructor and prototype keys are refused, at any depth", () => {
    const raws = [
      '{"type":"chat","turnId":"t","text":"hi","__proto__":{"polluted":1}}',
      '{"type":"chat","turnId":"t","text":"hi","constructor":{"prototype":{"polluted":1}}}',
      '{"__proto__":{"type":"chat","turnId":"t","text":"hi"}}',
      '{"type":"interrupt_decision","id":"wr_a","decision":"edit","editedArguments":{"a":{"__proto__":{"polluted":1}}}}',
      '{"type":"chat","text":"hi","attachments":[{"name":"a","constructor":{"prototype":{"polluted":1}}}]}',
    ];
    for (const raw of raws) {
      const r = parseClientFrame(raw);
      assert.equal(r.ok, false, raw);
      assert.equal({}.polluted, undefined);
      assert.equal(Object.prototype.polluted, undefined);
    }
  });

  test("a valid msg is a plain object with only its own listed fields", () => {
    const r = parseClientFrame(frame({ type: "stop", turnId: "t", extra: 1 }));
    assert.equal(r.ok, true);
    assert.equal(Object.getPrototypeOf(r.msg), Object.prototype);
    assert.deepEqual(Object.keys(r.msg).sort(), ["turnId", "type"]);
  });

  test("the error never holds the raw frame text (it may hold a secret)", () => {
    const bad = [
      `not json ${SECRET}`,
      frame({ type: SECRET }),
      frame({ type: "chat", turnId: SECRET.repeat(10), text: "x" }),
      frame({ type: "chat", turnId: "t", text: { secret: SECRET } }),
      frame({ type: "delete_memory", id: 7, content: SECRET }),
      frame({ type: "set_paths", paths: [SECRET, 3] }),
      frame({ type: "chat", turnId: "t", text: SECRET }) + "x".repeat(DEFAULT_MAX_FRAME_BYTES),
    ];
    for (const raw of bad) {
      const r = parseClientFrame(raw);
      assert.equal(r.ok, false);
      assert.ok(!JSON.stringify(r).includes(SECRET), `leaked in ${JSON.stringify(r.error)}`);
    }
  });
});
