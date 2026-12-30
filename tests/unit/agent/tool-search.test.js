import "#require-box";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  matchTools, groupDeferredTools, formatDeferredToolList, formatToolSearchResult, createToolSearchTool, TOOL_SEARCH_NAME,
} from "../../../lib/agent/host-tools/tool-search.js";

const descriptions = {
  db_query: "Run a read-only SQL query.",
  db_schema: "Show tables and columns.",
  fetch_url: "Fetch a web page by URL.",
  web_search: "Search the web.",
  fetch_github_issue: "Read one GitHub issue.",
};
const names = Object.keys(descriptions);
const groups = { database: new Set(["db_query", "db_schema"]), web: new Set(["fetch_url", "web_search"]), github: new Set(["fetch_github_issue", "create_github_issue"]) };
const describe_ = name => descriptions[name] ?? "";

describe("matchTools", () => {
  test("exact tool names win, in the order given", () => {
    assert.deepEqual(matchTools("web_search, db_query", { names, groups, describe: describe_ }), ["web_search", "db_query"]);
  });

  test("a group name loads the group's tools that exist", () => {
    assert.deepEqual(matchTools("github", { names, groups, describe: describe_ }), ["fetch_github_issue"]);
  });

  test("keywords match names and descriptions, best first", () => {
    assert.deepEqual(matchTools("show tables columns", { names, groups, describe: describe_ }), ["db_schema"]);
    assert.deepEqual(matchTools("fetch page url", { names, groups, describe: describe_ }), ["fetch_url", "fetch_github_issue"]);
  });

  test("a group word inside a phrase loads that group", () => {
    assert.deepEqual(matchTools("search the web", { names, groups, describe: describe_ }), ["fetch_url", "web_search"]);
  });

  test("a name the search may not see is never returned", () => {
    assert.deepEqual(matchTools("self_recall", { names, groups, describe: describe_ }), []);
    assert.deepEqual(matchTools("create_github_issue", { names, groups, describe: describe_ }), []);
  });

  test("short words and an empty query match nothing", () => {
    assert.deepEqual(matchTools("a an", { names, groups, describe: describe_ }), []);
    assert.deepEqual(matchTools("", { names, groups, describe: describe_ }), []);
    assert.deepEqual(matchTools(undefined, { names, groups, describe: describe_ }), []);
  });
});

describe("deferred tool list", () => {
  test("each tool is listed once, under its first group, and always-offered tools are left out", () => {
    const grouped = groupDeferredTools(
      ["read_file", "read_docx", "append_file", "custom_tool"],
      { "file-core": new Set(["read_file"]), "file-read": new Set(["read_file", "read_docx"]), "file-edit": new Set(["read_file", "read_docx", "append_file"]) },
      new Set(["read_file"]),
    );
    assert.deepEqual([...grouped], [["file-read", ["read_docx"]], ["file-edit", ["append_file"]], ["other", ["custom_tool"]]]);
  });

  test("the list names tool_search and the group summaries", () => {
    const text = formatDeferredToolList(new Map([["github", ["fetch_github_issue"]]]));
    assert.match(text, /tool_search/);
    assert.match(text, /- github \(GitHub issues and repos\): fetch_github_issue/);
  });

  test("nothing deferred means no list at all", () => {
    assert.equal(formatDeferredToolList(new Map()), "");
  });
});

describe("formatToolSearchResult", () => {
  test("says which tools are ready and which did not fit this turn", () => {
    const text = formatToolSearchResult({
      query: "database", matched: ["db_query", "db_schema"], offered: new Set(["db_query"]), describe: describe_, groupNames: [],
    });
    assert.match(text, /Loaded 1 tool\(s\)/);
    assert.match(text, /- db_query: Run a read-only SQL query\./);
    assert.match(text, /Not available in this turn .*: db_schema\./);
  });

  test("with schemaOf, a ready tool carries its full description and parameter schema", () => {
    const schema = { type: "object", properties: { sql: { type: "string" } }, required: ["sql"] };
    const text = formatToolSearchResult({
      query: "db_query", matched: ["db_query"], offered: new Set(["db_query"]), describe: () => "Run a read-only SQL query. Returns rows.", groupNames: [],
      schemaOf: () => schema,
    });
    assert.match(text, /- db_query: Run a read-only SQL query\. Returns rows\.\n  parameters: /);
    assert.deepEqual(JSON.parse(text.split("parameters: ")[1]), schema);
  });

  test("no match lists the groups to try", () => {
    const text = formatToolSearchResult({ query: "zzz", matched: [], offered: new Set(), describe: describe_, groupNames: ["web", "github"] });
    assert.match(text, /No tool matches "zzz"\. Try a group name: web, github\./);
  });
});

test("the host tool passes its arguments and the turn context to the runner", async () => {
  const seen = [];
  const tool = createToolSearchTool((args, context) => { seen.push([args, context]); return "ok"; });
  assert.equal(tool.name, TOOL_SEARCH_NAME);
  assert.deepEqual(tool.inputSchema.required, ["query"]);
  assert.equal(await tool.handler({ query: "web" }, { messages: [] }), "ok");
  assert.equal(await tool.handler(undefined, undefined), "ok");
  assert.deepEqual(seen, [[{ query: "web" }, { messages: [] }], [{}, {}]]);
});
