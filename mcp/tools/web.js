// mcp/tools/web.js
// Web tools: fetch_url, web_search.

import { z } from "zod";
import sanitizeHtml from "sanitize-html";
import { safeFetch }     from "../../lib/helpers/ssrfGuard.js";
import { logEgress }       from "../../lib/helpers/egressLog.js";
import { execFile }        from "node:child_process";
import { promisify }       from "node:util";

const execFileP = promisify(execFile);

// ─── Pure handler ─────────────────────────────────────────────────────────────

export async function fetchUrlHandler({ url, max_chars: _max, offset: _offset }) {
  const max_chars = _max !== undefined ? Number.parseInt(_max, 10) : undefined;
  const offset    = _offset !== undefined ? Math.max(0, Number.parseInt(_offset, 10) || 0) : 0;

  try {
    logEgress({ tool: "fetch_url", host: new URL(url).hostname });
    const response = await safeFetch(url, {
      headers: { "User-Agent": "Aperio/2.0" },
      signal:  AbortSignal.timeout(10_000),
    });
    if (!response.ok)
      return { content: [{ type: "text", text: `❌ HTTP ${response.status}: ${response.statusText}` }] };

    let text = await response.text();
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("html")) {
      text = sanitizeHtml(text, { allowedTags: [], allowedAttributes: {} })
        .replace(/&nbsp;/g, " ")
        .replace(/\s{3,}/g, "\n\n")
        .trim();
    }

    const limit     = Math.min(max_chars ?? 15_000, 15_000);
    const end       = offset + limit;
    const truncated = text.length > end;
    return {
      content: [{
        type: "text",
        text: `🌐 ${url}\n\n${text.slice(offset, end)}${truncated ? `\n\n⚠️ Truncated at ${end} of ${text.length} chars. Call again with offset: ${end} for the rest.` : ""}`,
      }],
    };
  } catch (err) {
    return { content: [{ type: "text", text: `❌ Fetch failed: ${err.message}` }] };
  }
}

const DDG_ENDPOINT = "https://html.duckduckgo.com/html/";
// A browser-like UA — DDG serves a CAPTCHA stub to obvious bots.
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// DDG wraps result links as //duckduckgo.com/l/?uddg=<encoded real url>. Unwrap
// to the real destination; pass through direct/protocol-relative hrefs.
function unwrapDdgHref(href) {
  const m = href.match(/[?&]uddg=([^&]+)/);
  let url = m ? decodeURIComponent(m[1]) : href;
  if (url.startsWith("//")) url = "https:" + url;
  return url;
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function cleanFragment(html) {
  return decodeEntities(sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }))
    .replace(/\s+/g, " ").trim();
}

// Parse DDG's HTML results page into [{title, url, snippet}].
// Anchored on the result__a links rather than the outer `<div class="result">`:
// DDG nests result__snippet inside child result__body divs, so a naive split on
// that class string severs the title from its snippet. Instead we walk each
// result__a and scan the span up to the next one for that result's snippet.
export function parseDdgResults(html, max) {
  const results = [];
  const re = /result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=result__a"|$)/g;
  let m;
  while ((m = re.exec(html)) && results.length < max) {
    const url   = unwrapDdgHref(m[1]);
    // Skip ads/redirects that don't resolve to an external host (DDG y.js links).
    if (!/^https?:/.test(url) || /^https?:\/\/(?:[^/]*\.)?duckduckgo\.com\//.test(url)) continue;
    const title = cleanFragment(m[2]);
    if (!title) continue;
    const snip  = m[3].match(/result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    results.push({ title, url, snippet: snip ? cleanFragment(snip[1]) : "" });
  }
  return results;
}

const DDG_BLOCKED_TEXT = "❌ DuckDuckGo blocked this search (bot check)\nNo results came back. Tell the user that web search is blocked right now. Do not guess the answer.";

function isDdgBlockPage(status, html) {
  return status === 202 || /anomaly(?:-modal|\.js)/.test(html);
}

const DDG_HEADERS = { "User-Agent": BROWSER_UA, "Accept": "text/html" };
const CURL_STATUS_MARK = "__APERIO_HTTP_STATUS__:";

export async function curlGet(url, headers, exec = execFileP) {
  const args = ["-sS", "--max-time", "10", "-w", `${CURL_STATUS_MARK}%{http_code}`];
  for (const [key, value] of Object.entries(headers)) args.push("-H", `${key}: ${value}`);
  args.push(url);
  const { stdout } = await exec("curl", args, { maxBuffer: 5 * 1024 * 1024, timeout: 12_000 });
  const at = stdout.lastIndexOf(CURL_STATUS_MARK);
  return { status: Number(stdout.slice(at + CURL_STATUS_MARK.length)), html: stdout.slice(0, at) };
}

async function getDdgPage(url) {
  try {
    return await curlGet(url, DDG_HEADERS);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const response = await fetch(url, { headers: DDG_HEADERS, signal: AbortSignal.timeout(10_000) });
  return { status: response.status, html: await response.text() };
}

async function searchDuckDuckGo(q, max, getPage) {
  logEgress({ tool: "web_search", host: "html.duckduckgo.com" });
  const { status, html } = await getPage(`${DDG_ENDPOINT}?q=${encodeURIComponent(q)}`);
  if (isDdgBlockPage(status, html)) return { error: DDG_BLOCKED_TEXT };
  if (status < 200 || status >= 300) return { error: `❌ web_search: HTTP ${status} from DuckDuckGo.` };
  return {
    results: parseDdgResults(html, max),
    emptyText: `🔎 No results for "${q}" (DuckDuckGo may have rate-limited this request — try again shortly).`,
  };
}

const TAVILY_ENDPOINT = "https://api.tavily.com/search";

const oneLine = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

export async function searchTavily(q, max, key, fetchImpl = fetch) {
  logEgress({ tool: "web_search", host: "api.tavily.com" });
  const response = await fetchImpl(TAVILY_ENDPOINT, {
    method: "POST",
    headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: q, max_results: max }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok)
    return { error: `❌ web_search: HTTP ${response.status} from Tavily. Check TAVILY_API_KEY and your Tavily plan.` };
  const data = await response.json();
  const results = (Array.isArray(data?.results) ? data.results : [])
    .filter(r => /^https?:\/\//.test(String(r?.url ?? "")))
    .slice(0, max)
    .map(r => ({ title: oneLine(r.title) || r.url, url: r.url, snippet: oneLine(r.content) }));
  return { results, emptyText: `🔎 No results for "${q}".` };
}

const searchText = (text) => ({ content: [{ type: "text", text }] });

export async function webSearchHandler(
  { query, max_results: _max },
  { getPage = getDdgPage, fetchImpl = fetch, tavilyKey = process.env.TAVILY_API_KEY } = {},
) {
  const max_results = _max !== undefined ? Math.min(Math.max(1, Number.parseInt(_max, 10) || 5), 10) : 5;
  const q = String(query ?? "").trim();
  if (!q) return searchText("❌ web_search: empty query.");

  try {
    const key = String(tavilyKey ?? "").trim();
    const found = key ? await searchTavily(q, max_results, key, fetchImpl) : await searchDuckDuckGo(q, max_results, getPage);
    if (found.error) return searchText(found.error);
    if (found.results.length === 0) return searchText(found.emptyText);

    const body = found.results.map((r, i) =>
      `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`).join("\n\n");
    return searchText(`🔎 Results for "${q}"\n\n${body}\n\nPick the most relevant result and call fetch_url on its URL to read the page. When you answer, cite the source by quoting its full URL — not just the site name.`);
  } catch (err) {
    return searchText(`❌ web_search failed: ${err.message}`);
  }
}

// ─── MCP registration ─────────────────────────────────────────────────────────

export function register(server, _ctx) {
  server.registerTool(
    "fetch_url",
    {
      description: "Fetch content from a URL. Use this instead of curl — it works within the sandbox, strips HTML tags, and returns up to 15,000 characters per call. Use offset to page through longer content.",
      inputSchema: z.object({
        url:       z.string().url().describe("The URL to fetch"),
        max_chars: z.number().min(500).max(15000).optional().describe("Max characters, default 15000"),
        offset:    z.number().min(0).optional().describe("Character offset to start from, for paging through truncated content"),
      }),
    },
    fetchUrlHandler
  );

  server.registerTool(
    "web_search",
    {
      description: "Search the web for a query and get back a ranked list of results (title, URL, snippet). Use this when you need to find pages but don't have a specific URL — then call fetch_url on a result to read it and cite it as the source.",
      inputSchema: z.object({
        query:       z.string().min(1).describe("The search query"),
        max_results: z.number().min(1).max(10).optional().describe("Number of results to return, default 5"),
      }),
    },
    (args) => webSearchHandler(args)
  );
}