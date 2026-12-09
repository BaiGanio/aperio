import { configOn } from "../../../lib/config.js";
import { spawn as nodeSpawn } from "node:child_process";
import { mkdirSync, readdirSync, renameSync, statSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { validateOutputSafe } from "../../helpers/validateOutput.js";
import { redactSecrets } from "../../helpers/redactSecrets.js";
import { summarizeArgs } from "../toolActivity.js";
import { createCodexTurnMeter, resolveCodexTurnBudgets } from "./codex-turn-meter.js";
import logger from "../../helpers/logger.js";
import { renderTurnContext } from "../user-turn.js";

const IMAGE_EXT_BY_MEDIA_TYPE = {
  "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg",
  "image/webp": "webp", "image/gif": "gif",
};

// Extracts the image content blocks (Aperio's `{type:"image", source:{type:
// "base64", media_type, data}}` shape, already assembled by imageHandler.js)
// from the latest user message — the same message latestUserText() reads its
// text from.
function latestUserImageBlocks(messages) {
  const lastUserMsg = [...messages].reverse().find(m => m.role === "user");
  const content = lastUserMsg?.content;
  if (!Array.isArray(content)) return [];
  return content.filter(b => b.type === "image" && b.source?.type === "base64" && b.source?.data);
}

// codex exec's `-i/--image <FILE>...` flag takes real file paths, not inline
// data — decode each block to a per-turn temp file under the session's
// scratch dir (or the OS tmp dir when no session scratch dir is active, e.g.
// an isolated/one-shot call). Returns the file paths in block order.
function writeTempCodexImages(blocks, dir) {
  if (!blocks.length) return [];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return blocks.map((block, i) => {
    const ext = IMAGE_EXT_BY_MEDIA_TYPE[block.source.media_type] || "png";
    const filePath = join(dir, `codex-image-${Date.now()}-${i}.${ext}`);
    writeFileSync(filePath, Buffer.from(block.source.data, "base64"));
    return filePath;
  });
}

function cleanupTempCodexImages(paths) {
  for (const p of paths) {
    try { unlinkSync(p); } catch (err) { logger.warn(`[codex] failed to remove temp image ${p}: ${err.message}`); }
  }
}

const ROOT_ARTIFACT_EXTENSIONS = new Set([
  ".csv", ".tsv", ".xls", ".xlsx", ".doc", ".docx", ".ppt", ".pptx",
  ".pdf", ".txt", ".xml", ".zip", ".png", ".jpg", ".jpeg", ".webp", ".gif",
]);

function tomlString(value) {
  return JSON.stringify(String(value ?? ""));
}

function tomlStringArray(values) {
  return `[${values.map(v => tomlString(v)).join(", ")}]`;
}

function enumValue(value, allowed, fallback) {
  return allowed.has(value) ? value : fallback;
}

function mapUsage(usage) {
  return {
    input_tokens: usage?.input_tokens ?? 0,
    input_tokens_kind: "aggregate",
    output_tokens: usage?.output_tokens ?? 0,
    thinking_tokens: usage?.reasoning_output_tokens ?? 0,
    cache_read_input_tokens: usage?.cached_input_tokens ?? 0,
    cache_creation_input_tokens: 0,
  };
}

function latestUserText(messages) {
  const lastUserMsg = [...messages].reverse().find(m => m.role === "user");
  return typeof lastUserMsg?.content === "string"
    ? lastUserMsg.content
    : lastUserMsg?.content?.find?.(b => b.type === "text")?.text ?? "";
}

function buildPrompt(messages, extraSystem = "", includeHistory = false) {
  const userText = redactSecrets(latestUserText(messages));
  const systemText = redactSecrets(extraSystem);
  const githubIssueDirective = /https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/issues\/\d+/i.test(userText)
    ? "## GitHub issue routing\nFor every GitHub issue URL in this request, call the Aperio MCP `fetch_github_issue` tool first. Do not try web search, curl, shell commands, repository grep, or local test fixtures before that tool. If the user's request authorizes a safe GitHub action and the issue calls for one, propose it once with `update_github_issue`. Do not narrate lookup attempts. After a pending-confirmation result, end with one concise sentence because the UI displays the actionable confirmation card."
    : "";
  const history = includeHistory
    ? messages.slice(0, -1).map(message => {
        const content = typeof message.content === "string"
          ? message.content
          : message.content?.filter?.(block => block.type === "text").map(block => block.text).join("\n") ?? "";
        return content.trim() ? `${message.role === "user" ? "User" : "Assistant"}: ${content.trim()}` : null;
      }).filter(Boolean).join("\n\n")
    : "";
  if (!systemText && !history && !githubIssueDirective) return userText;
  return [
    systemText,
    githubIssueDirective,
    history ? `## Conversation context\n${redactSecrets(history)}` : "",
    `## Current user request\n${userText}`,
  ].filter(Boolean).join("\n\n---\n\n");
}

function rootArtifactSnapshot(root) {
  try {
    return new Set(readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isFile() && ROOT_ARTIFACT_EXTENSIONS.has(extname(entry.name).toLowerCase()))
      .map(entry => entry.name));
  } catch {
    return new Set();
  }
}

function relocateNewRootArtifacts(root, scratchDir, before) {
  if (!scratchDir) return [];
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const moved = [];
  for (const entry of entries) {
    if (!entry.isFile() || before.has(entry.name)) continue;
    if (!ROOT_ARTIFACT_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;

    try {
      mkdirSync(scratchDir, { recursive: true, mode: 0o700 });
      let filename = entry.name;
      let destination = join(scratchDir, filename);
      try {
        statSync(destination);
        filename = `${Date.now()}-${filename}`;
        destination = join(scratchDir, filename);
      } catch { /* destination is available */ }
      renameSync(join(root, entry.name), destination);
      const sizeKb = Math.max(1, Math.round(statSync(destination).size / 1024));
      moved.push({
        filename,
        path: destination,
        url: `/scratch/${basename(scratchDir)}/${filename}`,
        sizeKb,
      });
    } catch (err) {
      logger.warn(`[codex] failed to relocate root artifact ${entry.name}: ${err.message}`);
    }
  }
  return moved;
}

// Canonical { name, args } for a codex --json `item`. `name` mirrors the real
// Aperio tool name where one exists (mcp_tool_call, whose `tool` field IS the
// hooked tool's name) so the chip label and TOOL_LABEL_KEYS lookup match the
// reference pipeline instead of leaking the raw shell command as a "name"
// (surface #10). `args` feeds `summarizeArgs` for the card's `arg` field.
// Unknown item types return null — no card, no legacy label, no seq consumed.
function describeItem(item) {
  if (!item) return null;
  if (item.type === "command_execution") return { name: "run_shell", args: { command: item.command } };
  if (item.type === "mcp_tool_call") {
    const name = item.tool || item.name || item.tool_name || item.server_tool_name || "mcp_tool";
    return { name, args: (item.arguments && typeof item.arguments === "object") ? item.arguments : {} };
  }
  if (item.type === "web_search") return { name: "web_search", args: { query: item.query } };
  if (item.type === "file_change") return { name: "file_change", args: { path: item.path } };
  return null;
}

const truncLine = (s, n) => {
  const line = (s || "").split("\n").find(l => l.trim()) ?? "";
  return line.length > n ? line.slice(0, n - 1) + "…" : line;
};

// { ok, summary } for a completed item — never invents a checkmark or output
// text the subprocess didn't report (plan Risks: "codex card synthesis
// lies"). `ok` falls back to true only when there is no failure signal at
// all (same "absence of ❌ means ok" convention as toolActivity.summarizeResult).
function itemOutcome(item) {
  // A reported status is authoritative: only "completed" is a real success —
  // "declined" (approval policy rejected the command), "failed", "error", and
  // any other non-"completed" terminal status are all failures to the user,
  // not just the two we happened to name first. Absent a status at all, fall
  // back to exit_code, then an honest default of true (no failure signal).
  const ok = item.status
    ? item.status === "completed"
    : typeof item.exit_code === "number" ? item.exit_code === 0 : true;
  const text = (typeof item.aggregated_output === "string" && item.aggregated_output.trim())
    || (typeof item.result === "string" && item.result.trim())
    || (typeof item.error === "string" && item.error.trim())
    || "";
  return text ? { ok, summary: truncLine(text, 80) } : { ok };
}

function buildCodexArgs({ prompt, provider, root, sessionId, images = [], ephemeral = false, noTools = false }) {
  const mcpPath = resolve(root, "mcp/index.js");
  const sandbox = enumValue(
    process.env.CODEX_SANDBOX,
    new Set(["read-only", "workspace-write", "danger-full-access"]),
    "workspace-write",
  );
  const approvalPolicy = enumValue(
    process.env.CODEX_APPROVAL_POLICY,
    new Set(["untrusted", "on-request", "never"]),
    "never",
  );
  // `approval_policy=never` cannot answer an MCP prompt. `approve` marks this
  // explicitly configured, required Aperio server as trusted for the run.
  const mcpApprovalMode = enumValue(
    process.env.CODEX_MCP_APPROVAL_MODE,
    new Set(["auto", "prompt", "approve"]),
    "approve",
  );
  const timeout = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  const toolTimeoutSec = timeout(process.env.CODEX_MCP_TOOL_TIMEOUT_SEC, 300);
  const startupTimeoutSec = timeout(process.env.CODEX_MCP_STARTUP_TIMEOUT_SEC, 20);
  // WS4/D1: without this, `--json` never emits a `reasoning` item at all (verified
  // live — the CLI's own config.toml default of "auto" only applies to the
  // interactive TUI, not `codex exec`), so the reasoning bubble stays permanently
  // empty for codex regardless of model_reasoning_effort. Free — it surfaces a
  // summary of tokens already billed as reasoning_output_tokens, not new ones.
  const reasoningSummary = enumValue(
    process.env.CODEX_REASONING_SUMMARY,
    new Set(["auto", "concise", "detailed", "none"]),
    "auto",
  );

  const common = [
    "exec",
    "--json",
    "--ignore-user-config",
    "--cd", root,
    "--sandbox", sandbox,
    "--model", provider.model,
    "-c", `model_reasoning_summary=${tomlString(reasoningSummary)}`,
    "-c", `approval_policy=${tomlString(approvalPolicy)}`,
    // Tool-free calls (summaries, handoffs) skip the MCP server entirely —
    // no server to start, no tool schemas to spend context on.
    ...(noTools ? [] : [
      "-c", `mcp_servers.aperio.command=${tomlString(process.execPath)}`,
      "-c", `mcp_servers.aperio.args=${tomlStringArray(["--no-warnings=ExperimentalWarning", mcpPath])}`,
      "-c", `mcp_servers.aperio.cwd=${tomlString(root)}`,
      "-c", "mcp_servers.aperio.required=true",
      "-c", `mcp_servers.aperio.startup_timeout_sec=${startupTimeoutSec}`,
      "-c", `mcp_servers.aperio.tool_timeout_sec=${toolTimeoutSec}`,
      "-c", `mcp_servers.aperio.default_tools_approval_mode=${tomlString(mcpApprovalMode)}`,
    ]),
  ];

  // One-shot evaluators deliberately do not resume a provider session. Avoid
  // leaving dozens of otherwise-unreferenced Codex threads behind; the eval
  // ledger and transcripts are their durable record.
  if (ephemeral) common.push("--ephemeral");

  if (configOn("CODEX_IGNORE_RULES")) common.push("--ignore-rules");

  // Use one `--image=<path>` occurrence per image.  Codex's variadic
  // `-i/--image <FILE>...` form greedily consumes the following positional
  // prompt as another image path, so `-i <path> ... <prompt>` silently turns
  // the prompt into stdin input.  The equals form keeps each image value
  // bounded while leaving the final positional prompt unambiguous.
  const imageArgs = images.map(path => `--image=${path}`);

  if (sessionId) {
    return [...common, ...imageArgs, "resume", sessionId, "--", prompt];
  }
  // Skill blocks begin with YAML frontmatter (`---`). Without an explicit
  // end-of-options delimiter clap parses the whole prompt as a CLI flag and
  // the model never receives the turn.
  return [...common, ...imageArgs, "--", prompt];
}

export async function runCodexLoop(messages, emitter, opts = {}, getAbort, setAbort, ctx) {
  const {
    provider, codexState, getProviderSessionId, updateProviderSessionId,
  } = ctx;
  const root = opts.root || ctx.root || process.cwd();
  const runtimeRoot = opts.runtimeRoot || ctx.runtimeRoot || root;
  const spawn = ctx.codexSpawn || nodeSpawn;
  const scratchDir = ctx.getActiveScratchDir?.() ?? null;
  const rootArtifactsBefore = rootArtifactSnapshot(root);
  const budgets = resolveCodexTurnBudgets(ctx.codexTurnEnv || process.env, {
    onInvalid: key => logger.warn(`[codex] invalid ${key}; using the safe registry default`),
  });
  const clock = ctx.codexClock?.now ? ctx.codexClock : undefined;
  const meter = createCodexTurnMeter({ budgets, now: clock?.now });
  const setTimer = ctx.codexSetTimeout || setTimeout;
  const clearTimer = ctx.codexClearTimeout || clearTimeout;

  let abortCtrl = getAbort?.();
  if (!abortCtrl) {
    abortCtrl = new AbortController();
    setAbort?.(abortCtrl);
  }

  emitter.send({ type: "stream_start" });

  let finalText = "";
  let streamedText = "";
  let finalUsage = mapUsage(null);
  let stderr = "";
  let buffer = "";
  let settled = false;
  let turnFailed = "";
  let elapsedTimer = null;
  let observedWarningSent = false;
  // Own seq space (this loop never touches callToolHooked's counter — codex
  // runs the MCP server in a subprocess, bypassing the hook entirely).
  let toolSeq = 0;
  const pendingCardItems = new Map(); // item.id -> { seq, name, startedAt }
  // WS4/D1: codex's --json reasoning item is not streamed token-by-token — it
  // arrives as one `item.completed` carrying the full summary text (`item.started`
  // for it is not guaranteed, observed live to be absent) — so each reasoning item
  // opens and closes its own reasoning_start/token/done triplet immediately,
  // mirroring how the other providers re-open a bubble after a tool-call pause.
  let reasoningOpen = false;

  const providerSessionKey = opts.providerSessionKey || "codex";
  const persistedSessionId = opts.aperioSessionId
    ? getProviderSessionId?.(opts.aperioSessionId, providerSessionKey)
    : null;
  // Scoped calls must never fall back to agent-global state: that would leak
  // one Aperio chat's Codex transcript into another connection.
  const resumeSessionId = opts.isolatedProviderSession
    ? null
    : opts.aperioSessionId
      ? persistedSessionId
      : codexState?.sessionId;
  // WS-B: reuse Aperio's own skill matcher (ensureTurn/getSkillPrompts via
  // ctx.getSkillsBlock) instead of pointing codex's native .codex/skills/
  // discovery at Aperio's skills/ dir — that would bypass the skill panel's
  // enable/disable state, the forced /skill command, and one-shot picks.
  const skillsBlock = ctx.getSkillsBlock?.(latestUserText(messages), opts.lang, messages) || "";
  const extraSystem = [skillsBlock, opts.extraSystem].filter(Boolean).join("\n\n---\n\n");
  const prompt = buildPrompt(renderTurnContext(messages), extraSystem, !resumeSessionId);

  const imageBlocks = latestUserImageBlocks(messages);
  const imagePaths = writeTempCodexImages(imageBlocks, scratchDir || tmpdir());

  const args = buildCodexArgs({
    prompt, provider, root, sessionId: resumeSessionId, images: imagePaths,
    ephemeral: opts.isolatedProviderSession === true,
    noTools: opts.noTools === true,
  });
  const env = {
    ...process.env,
    // The Codex CLI's API-key auth path reads OPENAI_API_KEY, not the
    // Aperio-facing CODEX_API_KEY setting — map it so the advertised config
    // actually authenticates. CODEX_API_KEY is the Codex-specific credential
    // (config.js reserves it for `codex exec`; OPENAI_API_KEY is documented
    // as generic), so it takes precedence over a generic OPENAI_API_KEY that
    // may be configured for an unrelated OpenAI-compatible provider.
    ...(process.env.CODEX_API_KEY ? { OPENAI_API_KEY: process.env.CODEX_API_KEY } : {}),
    APERIO_PROC_ROLE: "codex-provider",
    APERIO_PROVIDER_LOCAL: "0",
    // Shares the redaction-map storage location with the app's own trusted
    // mcp/index.js child (lib/agent/mcp-connect.js) so both agree on the same
    // directory when a non-default runtimeRoot is configured (review round 6,
    // P2) — a plain filesystem path, unlike APERIO_MCP_AUTH_TOKEN below,
    // which this spawn deliberately never receives: Codex must be able to
    // WRITE a redaction map via recall/self_recall but never redeem one
    // itself via the private "aperio/takeRedactionMap" side channel.
    APERIO_RUNTIME_ROOT: runtimeRoot,
  };
  let child;
  try {
    child = spawn("codex", args, {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      signal: abortCtrl.signal,
    });
  } catch (error) {
    cleanupTempCodexImages(imagePaths);
    const errText = `⚠️ Codex provider error: ${error.message}`;
    emitter.send({ type: "token", text: errText });
    const usage = { ...mapUsage(null), ...meter.snapshot() };
    emitter.send({ type: "stream_end", text: errText, usage });
    return errText;
  }

  const tripGuardrail = (candidate) => {
    if (!candidate || candidate.enforcement !== "live") return;
    logger.warn(`[codex] turn guardrail reached: ${candidate.kind}=${candidate.value} limit=${candidate.limit}`);
    if (!abortCtrl.signal.aborted) abortCtrl.abort();
  };

  if (budgets.timeoutMs > 0) {
    elapsedTimer = setTimer(
      () => tripGuardrail(meter.tripElapsed()),
      budgets.timeoutMs,
    );
    elapsedTimer.unref?.();
  }

  function handleEvent(ev) {
    if (meter.guardrail?.enforcement === "live" && ev.type !== "turn.completed") return;
    if (ev.type === "thread.started" && ev.thread_id) {
      const label = resumeSessionId ? " (resumed)" : " (new)";
      logger.info(`[codex] thread_id: ${ev.thread_id}${label}`);
      if (codexState && !opts.isolatedProviderSession) codexState.sessionId = ev.thread_id;
      if (opts.aperioSessionId && !opts.isolatedProviderSession) {
        updateProviderSessionId?.(opts.aperioSessionId, providerSessionKey, ev.thread_id);
      }
      return;
    }

    const itemGuardrail = meter.observeItem(ev.type, ev.item);
    tripGuardrail(itemGuardrail);

    if (ev.type === "item.started" && ev.item?.type === "reasoning") {
      if (!reasoningOpen) { reasoningOpen = true; emitter.send({ type: "reasoning_start" }); }
      return;
    }

    if (ev.type === "item.completed" && ev.item?.type === "reasoning") {
      if (!reasoningOpen) { reasoningOpen = true; emitter.send({ type: "reasoning_start" }); }
      if (ev.item.text) emitter.send({ type: "reasoning_token", text: ev.item.text });
      emitter.send({ type: "reasoning_done" });
      reasoningOpen = false;
      return;
    }

    if (ev.type === "item.started") {
      const described = describeItem(ev.item);
      if (!described) return;
      if (meter.guardrail?.enforcement === "live") return;
      emitter.send({ type: "tool", name: described.name });
      // Only items with an id can be resolved against their item.completed
      // counterpart; older/unknown item shapes still get the legacy label
      // above but no card (no seq to pair it with — never fabricate a match).
      if (ev.item.id != null) {
        const seq = ++toolSeq;
        pendingCardItems.set(ev.item.id, { seq, name: described.name, startedAt: Date.now() });
        emitter.send({ type: "tool_start", seq, name: described.name, arg: summarizeArgs(described.name, described.args) });
      }
      return;
    }

    if (ev.type === "item.completed" && ev.item?.type === "agent_message") {
      const text = ev.item.text ?? "";
      if (text) {
        if (streamedText) {
          emitter.send({ type: "token", text: "\n\n" });
          streamedText += "\n\n";
        }
        emitter.send({ type: "token", text });
        streamedText += text;
        finalText = text;
      }
      return;
    }

    if (ev.type === "item.completed") {
      const pending = ev.item?.id != null ? pendingCardItems.get(ev.item.id) : null;
      if (pending) {
        pendingCardItems.delete(ev.item.id);
        emitter.send({
          type: "tool_result",
          seq: pending.seq,
          name: pending.name,
          ms: Date.now() - pending.startedAt,
          ...itemOutcome(ev.item),
        });
      }
      return;
    }

    if (ev.type === "turn.completed") {
      finalUsage = mapUsage(ev.usage);
      const tokenGuardrail = meter.observeProcessedTokens(finalUsage.input_tokens);
      if (tokenGuardrail?.enforcement === "observed" && !observedWarningSent) {
        observedWarningSent = true;
        const warning = `⚠️ Codex observed aggregate-token ceiling reached (${tokenGuardrail.value}/${tokenGuardrail.limit}). ` +
          `The answer completed, but future turns may need a narrower request or a higher ${tokenGuardrail.setting} limit.`;
        emitter.send({ type: "token", text: `\n\n${warning}` });
        streamedText += `\n\n${warning}`;
        finalText = `${streamedText || finalText}\n\n${warning}`.trim();
      }
      logger.info(
        `[codex] turn usage: processed=${finalUsage.input_tokens} cached=${finalUsage.cache_read_input_tokens}` +
        ` output=${finalUsage.output_tokens} reasoning=${finalUsage.thinking_tokens}`,
      );
      return;
    }

    if (ev.type === "turn.failed" || ev.type === "error") {
      const msg = ev.error?.message || ev.message || "Codex turn failed";
      turnFailed = msg;
      logger.warn(`[codex] ${msg}`);
    }
  }

  function handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      handleEvent(JSON.parse(trimmed));
    } catch (err) {
      logger.warn(`[codex] ignored non-JSON output: ${trimmed.slice(0, 200)}`);
    }
  }

  child.stdout?.setEncoding?.("utf8");
  const onStdoutData = chunk => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      handleLine(line);
    }
  };
  child.stdout?.on("data", onStdoutData);

  child.stderr?.setEncoding?.("utf8");
  const onStderrData = chunk => {
    stderr += chunk;
  };
  child.stderr?.on("data", onStderrData);

  let onChildError;
  let onChildClose;
  const exitCode = await new Promise(resolveExit => {
    onChildError = err => {
      if (settled) return;
      settled = true;
      resolveExit({ code: null, error: err });
    };
    onChildClose = code => {
      if (settled) return;
      settled = true;
      resolveExit({ code });
    };
    child.on("error", onChildError);
    child.on("close", onChildClose);
  });

  child.stdout?.removeListener?.("data", onStdoutData);
  child.stderr?.removeListener?.("data", onStderrData);
  child.removeListener?.("error", onChildError);
  child.removeListener?.("close", onChildClose);

  if (buffer.trim()) handleLine(buffer);

  cleanupTempCodexImages(imagePaths);
  if (elapsedTimer) clearTimer(elapsedTimer);
  const metrics = meter.snapshot();
  finalUsage = {
    ...finalUsage,
    ...metrics,
  };

  // Any item that started but never reached item.completed (abort, crash,
  // turn.failed mid-tool, a dropped event) must not leave its card stuck in
  // "running" forever on the frontend — resolve it as failed now that the
  // process has exited. Real elapsed time up to this point, no fabricated
  // summary (we genuinely don't know what happened to it).
  for (const pending of pendingCardItems.values()) {
    emitter.send({ type: "tool_result", seq: pending.seq, name: pending.name, ok: false, ms: Date.now() - pending.startedAt });
  }
  pendingCardItems.clear();

  // A reasoning item that started (or was inferred open) but never reached
  // item.completed must not leave the collapsed bubble stuck in its "thinking…"
  // state forever.
  if (reasoningOpen) { emitter.send({ type: "reasoning_done" }); reasoningOpen = false; }

  const guardrail = meter.guardrail;
  if (abortCtrl.signal.aborted) {
    if (!guardrail || guardrail.enforcement !== "live") {
      emitter.send({ type: "stream_end", text: "", usage: finalUsage });
      return "";
    }
    const limitText = `⚠️ Codex turn limit reached (${guardrail.setting}: ${guardrail.value}/${guardrail.limit}). ` +
      `The turn was interrupted; retry with a narrower request or raise ${guardrail.setting}.`;
    emitter.send({ type: "token", text: limitText });
    finalText = limitText;
  }

  if ((!guardrail || guardrail.enforcement === "observed") && exitCode.error) {
    logger.error("[codex] process error:", exitCode.error.message);
    const errText = `⚠️ Codex provider error: ${exitCode.error.message}`;
    emitter.send({ type: "token", text: errText });
    finalText = streamedText || errText;
  } else if ((!guardrail || guardrail.enforcement === "observed") && exitCode.code !== 0) {
    const detail = stderr.trim() || `exit code ${exitCode.code}`;
    logger.error(`[codex] process exited with ${detail}`);
    const errText = `⚠️ Codex provider error: ${detail}`;
    emitter.send({ type: "token", text: errText });
    finalText = streamedText || errText;
  } else if ((!guardrail || guardrail.enforcement === "observed") && turnFailed) {
    const errText = `⚠️ Codex provider error: ${turnFailed}`;
    emitter.send({ type: "token", text: errText });
    finalText = streamedText || errText;
  } else if ((!guardrail || guardrail.enforcement === "observed") && !finalText && !streamedText) {
    const errText = "⚠️ Codex provider error: Codex exited without a final response";
    emitter.send({ type: "token", text: errText });
    finalText = errText;
  }

  const relocated = relocateNewRootArtifacts(root, scratchDir, rootArtifactsBefore);
  if (relocated.length) {
    for (const file of relocated) {
      emitter.send({
        type: "generated_file",
        filename: file.filename,
        url: file.url,
        sizeKb: file.sizeKb,
      });
    }
    const paths = relocated.map(file => `- ${file.path}`).join("\n");
    const note = `Aperio moved generated artifact${relocated.length === 1 ? "" : "s"} into the session workspace:\n${paths}`;
    emitter.send({ type: "token", text: `\n\n${note}` });
    streamedText += `\n\n${note}`;
    finalText = finalText ? `${finalText}\n\n${note}` : note;
  }

  const validatedText = validateOutputSafe(finalText || streamedText, "codex");
  emitter.send({ type: "stream_end", text: validatedText, usage: finalUsage });
  return validatedText;
}
