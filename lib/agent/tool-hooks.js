// lib/agent/tool-hooks.js — Tool-call wrapping, failure budgeting, artifact surfacing.
//
// Extracted from lib/agent/index.js:runAgentLoop. This module encapsulates the
// tool-call hook (callToolHooked) and its helper functions (surfaceArtifact,
// flushDownloadCards, surfaceScratchArtifacts, recordFailure, budgetMessage,
// verifyFileClaims) that were previously ~360 lines of nested closures inside
// the agent loop.
//
// Architecture:
//   createToolHooks(deps)        — one-time factory, captures stable dependencies
//     → makeTurnHooks(emitter, turnStartMs)  — per-turn factory, creates fresh
//       mutable state
//       → { callToolHooked, surfaceArtifact, surfaceScratchArtifacts,
//           flushDownloadCards, verifyFileClaims, toolSeq, failures }

import { relative } from "node:path";
import { isInside, realpathSafe } from "../routes/paths.js";
import { createLifecycleRunner } from "./middleware.js";
import {
  createToolSafetyMiddleware,
  TOOL_FAILURE_BUDGET,
  TOOL_SAFETY_MIDDLEWARE_NAMES,
} from "./tool-safety-middleware.js";
import { createToolResultOffloadMiddleware } from "./model-context-middleware.js";
import { createPlanningToolMiddleware } from "./planning-middleware.js";
import { resolveScopedSearchPath, selectSearchScope } from "./search-scopes.js";
import { createArtifactLifecycle } from "./artifact-lifecycle.js";
import { createToolGate } from "./tool-gate.js";
import { maskToolResult, prepareLocalWrite } from "./redacted-writes.js";
import { isArtifactPath } from "../context/artifactRetrieval.js";
import { changeIn, confirmTokenIn } from "../security/confirmToken.js";
import { readNetAsk, readSandboxAsk, SANDBOX_ASK_TOOLS } from "../helpers/sandboxAsk.js";

const DOWNLOADABLE_EXT = /\.(pptx|pdf|docx|xlsx|xls|csv|tsv|html?|svg|md|txt|text|json|xml)$/i;
// Source-code deliverables (a developer asking "generate me a TypeScript file").
// Surfaced as cards too, but ONLY at end of turn and ONLY if the file was not
// executed this turn — see surfaceCodeArtifacts. Extension cannot tell a
// requested .js/.py deliverable from a generator script the model runs to build
// a PDF/pptx; execution can, so the runner languages (js/cjs/mjs/py) are
// excluded by having been run, not by their extension.
const CODE_EXT = /\.(ts|tsx|js|jsx|cjs|mjs|py|cs|go|java|rb|rs|cpp|cc|c|h|hpp|kt|swift|php|scala|sql|sh|bash|css|scss|less|vue|svelte|yaml|yml|toml)$/i;
const RUNNER_SCRIPT_EXT = /\.(?:js|cjs|mjs|py)$/i;
const IMAGE_EXT = /\.(png|jpg|jpeg|gif|webp)$/i;

// Code in scratch is ambiguous: it can be the requested deliverable, or an
// unfinished generator for a PDF/PPTX/etc. Only surface it when the user
// explicitly asked for a code file. Execution remains a second exclusion gate
// because a requested-looking filename can still be a generator that was run.
function hasExplicitCodeDeliverableIntent(text) {
  const t = String(text || "").toLowerCase();
  if (!t) return false;
  const action = "(?:create|write|generate|make|provide|return|deliver|save|export|edit|modify|fix)";
  const extension = "[a-z0-9][\\w.-]*\\.(?:ts|tsx|js|jsx|cjs|mjs|py|cs|go|java|rb|rs|cpp|cc|c|h|hpp|kt|swift|php|scala|sql|sh|bash|css|scss|less|vue|svelte|yaml|yml|toml)";
  const namedCode = "(?:source\\s+code|code\\s+file|(?:typescript|javascript|python|c#|c\\+\\+|java|ruby|rust|go|kotlin|swift|php|scala|sql|shell|bash|css|scss|vue|svelte|yaml|toml)(?:\\s+[a-z-]+){0,2}\\s+(?:file|script|module|component))";
  const target = `(?:${extension}|${namedCode})`;
  return new RegExp(`\\b${action}\\b[\\s\\S]{0,100}\\b${target}\\b`, "i").test(t) ||
    new RegExp(`\\b${target}\\b[\\s\\S]{0,100}\\b${action}\\b`, "i").test(t);
}

function hasGeneratedArtifactIntent(text) {
  const t = String(text || "").toLowerCase();
  if (!t) return false;
  const action = "(?:create|generate|build|make|produce|convert|export|render)";
  const target = "(?:[a-z0-9][\\w.-]*\\.(?:pptx|pdf|docx|xlsx)|pptx|docx|xlsx|powerpoint|presentation|slide\\s+deck|slideshow|pdf\\s+(?:file|report|document)|(?:file|report|document)\\s+(?:as|to|in)\\s+pdf|word\\s+document|excel\\s+(?:file|workbook)|spreadsheet)";
  return new RegExp(`\\b${action}\\b[\\s\\S]{0,120}\\b${target}\\b`, "i").test(t) ||
    new RegExp(`\\b${target}\\b[\\s\\S]{0,120}\\b${action}\\b`, "i").test(t);
}

function canonicalizeEditArgs(args) {
  const oldAliases = ["old", "oldText", "oldStr", "old_str", "old string"];
  const newAliases = ["new", "newText", "newStr", "new_str", "new string"];
  const pick = (keys) => {
    for (const key of keys) {
      if (typeof args[key] === "string") return args[key];
    }
    return undefined;
  };
  if (typeof args.old_string !== "string") {
    const oldString = pick(oldAliases);
    if (oldString !== undefined) args.old_string = oldString;
  }
  if (typeof args.new_string !== "string") {
    const newString = pick(newAliases);
    if (newString !== undefined) args.new_string = newString;
  }
  for (const key of [...oldAliases, ...newAliases]) delete args[key];
  return args;
}

function missingSandboxHint(output) {
  return output?.match(/the (OS sandbox cannot start .+?question)/)?.[1].replace(/^/, "The ") ?? null;
}

/**
 * One-time factory. Call once per agent session; the returned `makeTurnHooks`
 * is called at the start of each runAgentLoop invocation to create fresh
 * per-turn mutable state.
 */
export function createToolHooks({
  callTool,              // base MCP tool caller (from createAgent)
  offloadToolResult = null, // lossless oversized-result offloader
  readArtifact = null,   // owner-bound read-only artifact tool
  clearDocSessionCache = null, // invalidates docgraph's doc_batch session dedup cache (see createToolResultOffloadMiddleware)
  takeRedactionMap = null, // redeems a recall/self_recall redaction-map correlation id (Privacy Shield redact mode, issue #531)
  summarizeArgs,         // from lib/agent/toolActivity.js
  summarizeResult,       // from lib/agent/toolActivity.js
  getActiveScratchDir,   // from lib/routes/paths.js
  resolveScratchPath,    // from lib/routes/paths.js
  validateWrittenFile,   // from lib/tools/validateWrittenFile.js
  logger,                // the agent logger
  WRITE_TOOLS,           // Set of write-tool names (from tool-profiles.js)
  CONFIRM_TOOLS,         // Set of confirm-before-write tool names
  existsSync,            // from fs
  statSync,              // from fs
  readdirSync,           // from fs
  basename,              // from path
  join,                  // from path
}) {

  /**
   * Per-turn factory. Call at the start of every runAgentLoop invocation.
   * Creates fresh mutable state so each turn has its own failure budget,
   * download-card queue, and artifact dedup set.
   *
   * @param {object} emitter    — the turn's event emitter
   * @param {number} turnStartMs — Date.now() at turn start
   * @param {object|null} [toolCallMeta] — per-turn metadata forwarded verbatim
   *   to every callTool() call this turn (e.g. docSessionId for docgraph's
   *   session-scoped dedup). Captured in THIS call's own closure — never a
   *   shared/module-level variable — so concurrent turns on the same shared
   *   agent instance can never cross-contaminate each other's metadata.
   * @returns {object} hook functions + mutable state references
   */
  return function makeTurnHooks(
    emitter,
    turnStartMs,
    artifactContext = null,
    lifecycleTrace = null,
    turnContext = null,
    planningState = null,
    toolCallMeta = null,
  ) {
    let toolSeq = 0;
    const workflowSequence = []; // { name, summary, ok } per successful tool call this turn
    const activeScopes = [];     // { trigger, content, title, path } scope preferences active this turn
    const redactionMap = turnContext?.redactionMap ?? new Map();
    async function absorbRedaction(raw) {
      const sc = raw?.structuredContent;
      if (!sc) return;
      if (sc.redactionMap && typeof sc.redactionMap === "object") {
        for (const [token, original] of Object.entries(sc.redactionMap)) redactionMap.set(token, original);
        return;
      }
      if (typeof sc.redactionCorrelationId === "string" && takeRedactionMap) {
        const rm = await takeRedactionMap(sc.redactionCorrelationId);
        if (rm && typeof rm === "object") {
          for (const [token, original] of Object.entries(rm)) redactionMap.set(token, original);
        }
      }
    }
    let scopeUserQuery = "";
    const safety = createToolSafetyMiddleware({
      emitter,
      logger,
      writeTools: WRITE_TOOLS,
      userText: turnContext?.userText ?? "",
    });
    const safetyRunner = createLifecycleRunner(safety.middleware, { trace: lifecycleTrace });
    const { failures, taint, recordFailure, budgetMessage } = safety;
    // Runs strictly after safetyRunner's afterTool below (WS1 lifecycle-trace
    // ordering requirement) — never before, and never able to block a call.
    const plannerRunner = planningState
      ? createLifecycleRunner([createPlanningToolMiddleware({ state: planningState, emitter, logger })], { trace: lifecycleTrace })
      : null;
    const surfacedArtifacts = new Set();
    const offloadedArtifactIds = new Set();
    const offloadRunner = createLifecycleRunner([
      createToolResultOffloadMiddleware({
        offloadToolResult,
        artifactContext,
        artifactIds: offloadedArtifactIds,
        emitter,
        logger,
        clearDocSessionCache,
        docSessionId: toolCallMeta?.docSessionId ?? null,
      }),
    ], { trace: lifecycleTrace });
    const downloadCards = [];
    // A generator's signed tool result is authoritative. Retain it so the final
    // answer guard verifies the exact file, including artifacts produced by an
    // isolated standalone MCP run outside this turn's session scratch.
    const verifiedArtifacts = new Map();
    const artifactLifecycle = createArtifactLifecycle({
      scratchDir: getActiveScratchDir(), existsSync, statSync, basename,
    });
    // Resolved paths of scripts the model executed this turn (run_node_script /
    // run_python_script). These are generators/intermediates — never surfaced as
    // code deliverables, even though their .js/.py extension otherwise would be.
    const executedScripts = new Set();
    // Scratch code files the model wrote BY NAME this turn (write_file/edit_file/
    // append_file). Unlike the directory sweep these are unambiguous: the model
    // chose the path and handed it to a write tool, so they surface as cards
    // whether or not the prompt matched the intent heuristic. Execution is still
    // the exclusion gate — a script it ran is a generator, not the result.
    const writtenCodeFiles = new Set();
    const codeDeliverableIntent = hasExplicitCodeDeliverableIntent(turnContext?.userText);
    const generatedArtifactIntent = hasGeneratedArtifactIntent(turnContext?.userText);
    // ── Artifact surfacing ─────────────────────────────────────────────────

    function scratchUrl(absPath) {
      const rel = absPath.replace(/\\/g, "/").split("/var/scratch/")[1];
      return rel ? `/scratch/${rel}` : null;
    }

    async function scratchImageUrl(printedPath, scratchDir, realScratch) {
      const real = await realpathSafe(printedPath);
      if (!isInside(real, realScratch) || !IMAGE_EXT.test(real)) return null;
      try {
        if (!statSync(real).isFile()) return null;
      } catch {
        return null;
      }
      return scratchUrl(join(scratchDir, relative(realScratch, real)));
    }

    async function linkScratchImages(text, scratchDir) {
      const realScratch = await realpathSafe(scratchDir);
      const printedPaths = new Set([...text.matchAll(/^(\/[^\s]+)/gm)].map(m => m[1]).filter(p => IMAGE_EXT.test(p)));
      let linked = text;
      for (const printedPath of printedPaths) {
        const url = await scratchImageUrl(printedPath, scratchDir, realScratch);
        if (url) linked = linked.replaceAll(printedPath, () => url);
      }
      return linked;
    }

    function pushCard(absPath) {
      let st;
      try { st = statSync(absPath); } catch { return; }
      const key = `${absPath}:${st.size}`;
      if (surfacedArtifacts.has(key)) return;
      const url = scratchUrl(absPath);
      if (!url) return;
      surfacedArtifacts.add(key);
      const displayName = basename(absPath).replace(/^[0-9a-f]{8}-/, "");
      downloadCards.push({
        type: "generated_file",
        filename: displayName,
        url,
        sizeKb: Math.max(1, Math.round(st.size / 1024)),
      });
    }

    /** Queue a download card for a generated deliverable in the scratch workspace. */
    function surfaceArtifact(absPath) {
      // Chokepoint guard for docs/data/text: only deliverables become download
      // cards. Generator scripts and intermediates are never the "result" handed
      // to the user, no matter which call path reaches here. Source-code
      // deliverables go through surfaceCodeArtifacts instead (execution-aware).
      if (!DOWNLOADABLE_EXT.test(absPath)) return;
      pushCard(absPath);
    }

    /**
     * End-of-turn scan for source-code deliverables (a developer asked for a
     * .ts/.cs/.py/... file). Surfaces code files modified this turn, EXCEPT any
     * the model executed — those are generators producing the real artifact, not
     * the result. Deferred to turn end so the full set of executed scripts is
     * known before deciding what counts as a deliverable.
     */
    function surfaceCodeArtifacts() {
      // A file the model wrote by name and never ran is a deliverable by
      // construction. It surfaces even when the prompt never asked for a file:
      // the model saying "I saved it to parse-numeric-config.js" with no card
      // beneath leaves the user with a claim they cannot open. The heuristic
      // below still gates the broad sweep, where the same certainty is absent.
      for (const abs of writtenCodeFiles) {
        if (executedScripts.has(abs)) continue;
        pushCard(abs);
      }
      if (!codeDeliverableIntent) return;
      const scratch = getActiveScratchDir();
      if (!scratch) return;
      for (const abs of listFilesRecursive(scratch)) {
        if (!CODE_EXT.test(abs)) continue;
        if (executedScripts.has(abs)) continue;   // generator, not a deliverable
        let st;
        try { st = statSync(abs); } catch { continue; }
        if (st.mtimeMs < turnStartMs - 1000) continue;
        pushCard(abs);
      }
    }

    /** Emit all queued download cards and reset the queue. */
    function flushDownloadCards() {
      surfaceCodeArtifacts();   // execution-aware code-deliverable scan (turn end)
      const seen = new Set();
      for (const card of downloadCards) {
        if (seen.has(card.url)) continue;
        seen.add(card.url);
        emitter.send(card);
      }
      downloadCards.length = 0;
    }

    /**
     * Recursively lists files under `dir`, up to `maxDepth` directory levels
     * below it. Models routinely nest a generated deliverable one level down
     * (observed: an invented "outputs/deck.pptx" folder) — a flat readdir
     * alone never surfaces it, so the file sits in the workspace with no
     * download/preview card even though it was written correctly. Skips
     * `node_modules` (a run_node_script-triggered `npm install` can drop tens
     * of thousands of files there) and dotfiles.
     */
    function listFilesRecursive(dir, maxDepth = 3) {
      const out = [];
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
      for (const e of entries) {
        if (e.name === "node_modules" || e.name.startsWith(".")) continue;
        const abs = join(dir, e.name);
        if (e.isFile()) out.push(abs);
        else if (e.isDirectory() && maxDepth > 0) out.push(...listFilesRecursive(abs, maxDepth - 1));
      }
      return out;
    }

    /** Scan the scratch workspace for new downloadable artifacts this turn. */
    function surfaceScratchArtifacts() {
      const scratch = getActiveScratchDir();
      if (!scratch) return;
      for (const abs of listFilesRecursive(scratch)) {
        if (!DOWNLOADABLE_EXT.test(abs)) continue;
        let st;
        try { st = statSync(abs); } catch { continue; }
        if (st.mtimeMs < turnStartMs - 1000) continue;
        surfaceArtifact(abs);
      }
    }

    async function callToolHooked(name, input) {
      return maskToolResult(await runToolCall(name, input), redactionMap);
    }

    async function runToolCall(name, input) {
      const rawArgs = input?.parameters !== undefined ? input.parameters : (input ?? {});
      const beforeSafety = await safetyRunner.run("beforeTool", {
        name,
        callArgs: rawArgs,
      });
      if (beforeSafety.stopped) return beforeSafety.value;
      const callArgs = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? Object.assign(rawArgs, beforeSafety.request.callArgs)
        : { ...beforeSafety.request.callArgs };

      if (name === "edit_file") canonicalizeEditArgs(callArgs);

      if (name === "write_file") {
        if (typeof callArgs.path === "string") callArgs.path = await resolveScratchPath(callArgs.path, { redirectProjectRoot: true });
      } else if (name === "edit_file" || name === "append_file" || name === "read_file") {
        if (typeof callArgs.path === "string") callArgs.path = await resolveScratchPath(callArgs.path, { mustExist: true });
      } else if (name === "run_node_script" || name === "run_python_script") {
        if (typeof callArgs.script === "string") {
          callArgs.script = await resolveScratchPath(callArgs.script, { mustExist: true });
          executedScripts.add(callArgs.script);
        }
      } else if (name === "office_convert") {
        if (typeof callArgs.input === "string") callArgs.input = await resolveScratchPath(callArgs.input, { mustExist: true });
      } else if (name === "run_shell") {
        if (typeof callArgs.cwd !== "string" || !callArgs.cwd) {
          delete callArgs.cwd;
          const scratch = getActiveScratchDir();
          if (scratch) callArgs.cwd = scratch;
        }
      }

      if (activeScopes.length > 0 && name === "grep_files") {
        const pattern = callArgs.pattern || "";
        const scope = selectSearchScope(activeScopes, { userQuery: scopeUserQuery, pattern });
        if (scope?.path) {
          callArgs.path = resolveScopedSearchPath(scope.path, callArgs.path);
        }
      }

      const localWrite = prepareLocalWrite(name, callArgs, redactionMap);
      const callInput = input?.parameters !== undefined
        ? { ...input, parameters: localWrite.args }
        : localWrite.args;

      const seq = ++toolSeq;
      emitter.send({
        type: "tool_start",
        seq,
        name,
        arg: summarizeArgs(name, callArgs),
        arguments: { ...callArgs },
      });
      const startedAt = Date.now();
      const showNetAsk = ({ message }) => {
        const ask = readNetAsk(message);
        if (ask) emitter.send({ type: "sandbox_net_ask", ...ask, tool: name });
      };
      const isArtifactRead = name === "read_file" && isArtifactPath(callArgs.path);
      const result = isArtifactRead
        ? (readArtifact ? readArtifact(callArgs, artifactContext) : "❌ Artifact read error: artifacts are not available here")
        : localWrite.refusal ?? await callTool(name, callInput, toolCallMeta, {
            onRawResult: absorbRedaction,
            hostContext: turnContext,
            signal: turnContext?.getSignal?.(),
            ...(SANDBOX_ASK_TOOLS.has(name) ? { onProgress: showNetAsk } : {}),
          });

      const { ok, summary, details, detail, memories } = summarizeResult(name, result, artifactContext?.tokenScale);

      function sendToolResult(artifact) {
        artifactLifecycle.recordToolResult(name, callArgs, result);
        emitter.send({
          type: "tool_result", seq, name, ok, summary, ms: Date.now() - startedAt,
          ...(artifact ? {} : {
            ...(details ? { details } : {}), ...(detail ? { detail } : {}), ...(memories ? { memories } : {}),
          }),
          ...(artifact ? { artifact } : {}),
        });
        if (ok) workflowSequence.push({ name, summary: summarizeArgs(name, callArgs), ok });
      }

      async function finalizeToolResult(finalText) {
        const offloaded = await offloadRunner.run("afterTool", { name, result: finalText });
        const artifact = offloaded.request.artifact;
        return { text: offloaded.request.result, artifact };
      }

      if (isArtifactRead) {
        const checked = await safetyRunner.run("afterTool", {
          name,
          callArgs,
          result,
          modelResult: result,
        });
        sendToolResult();
        return checked.stopped ? checked.value : checked.request.modelResult;
      }

      const afterSafety = await safetyRunner.run("afterTool", {
        name,
        callArgs,
        result,
        modelResult: result,
      });
      if (afterSafety.stopped) {
        sendToolResult();
        return afterSafety.value;
      }
      let modelResult = maskToolResult(afterSafety.request.modelResult, redactionMap);

      if (plannerRunner) await plannerRunner.run("afterTool", { name, callArgs, result });

      const sandboxAsk = SANDBOX_ASK_TOOLS.has(name) ? readSandboxAsk(result) : null;
      if (sandboxAsk?.kind === "run") {
        emitter.send({
          type: "action_confirm_pending",
          token: sandboxAsk.token,
          label: name === "run_shell" ? "Run this command?" : "Run this script?",
          summary: [sandboxAsk.target, "The OS sandbox is not active, so it runs with your full user rights.", missingSandboxHint(sandboxAsk.output)].filter(Boolean).join("\n"),
          tool: name,
          sandbox: { kind: "run" },
        });
        emitter._confirmPending = true;
        sendToolResult();
        return `⏸️ Nothing ran yet: the user is asked to allow this ${name === "run_shell" ? "command" : "script"} (no OS sandbox on this machine). If they allow it, Aperio runs it and gives you the result. STOP — do NOT call ${name} again. End your turn now.`;
      }
      if (sandboxAsk) {
        const writes = sandboxAsk.paths.some(({ write }) => write);
        const list = sandboxAsk.paths.map(({ path }) => path).join("\n");
        emitter.send({
          type: "action_confirm_pending",
          token: sandboxAsk.token,
          label: `A script wants to ${writes ? "write" : "read"} ${sandboxAsk.paths.length > 1 ? "files" : "a file"} outside your allowed folders`,
          summary: `${sandboxAsk.paths.length > 1 ? "Files" : "File"}: ${list}`,
          tool: name,
          sandbox: { folder: sandboxAsk.folder, write: writes },
        });
        emitter._confirmPending = true;
        sendToolResult();
        return `⚠️ The sandbox blocked access outside the allowed folders: ${sandboxAsk.paths.map(({ path }) => path).join(", ")}. The user is asked to allow it; if they do, Aperio runs the same call again by itself. STOP — do NOT call ${name} again and do NOT try other paths. End your turn now.\n\nOutput of this run:\n${sandboxAsk.output}`;
      }

      if (name === "write_file" && ok && typeof callArgs.path === "string"
          && callArgs.path.replace(/\\/g, "/").includes("/var/scratch/") && DOWNLOADABLE_EXT.test(callArgs.path)) {
        surfaceArtifact(callArgs.path);
      }
      if (WRITE_TOOLS.has(name) && ok && typeof callArgs.path === "string"
          && callArgs.path.replace(/\\/g, "/").includes("/var/scratch/") && CODE_EXT.test(callArgs.path)) {
        writtenCodeFiles.add(callArgs.path);
      }

      if (name === "recall" && result && result !== "No memories found." && result !== "No result") {
        emitter.send({ type: "recall_result", text: result });
      }
      if (name === "remember") {
        const args = callArgs;
        if (args.expires_at) {
          const expiryDate = new Date(args.expires_at);
          const isValidFuture = !Number.isNaN(expiryDate.getTime()) && expiryDate > new Date(Date.now() + 3600_000);
          if (isValidFuture) {
            const idMatch = typeof result === "string" && result.match(/\(id: ([0-9a-f-]{36})\)/);
            if (idMatch) {
              emitter.send({ type: "ttl_chip", id: idMatch[1], memType: args.type, title: args.title, expires_at: args.expires_at });
            }
          }
        }
      }
      if ((name === "generate_xlsx" || name === "generate_docx") && typeof result === "string" && result.startsWith("APERIO_FILE:")) {
        try {
          const fileInfo = JSON.parse(result.slice("APERIO_FILE:".length));
          if (typeof fileInfo.path === "string" && existsSync(fileInfo.path)) {
            verifiedArtifacts.set(basename(fileInfo.filename), fileInfo);
          }
          downloadCards.push({
            type: "generated_file",
            filename: fileInfo.filename,
            url: fileInfo.url,
            sizeKb: fileInfo.sizeKb,
            ...(fileInfo.path ? { path: fileInfo.path } : {}),
          });
          const savedAt = fileInfo.path ? `\nSaved at: ${fileInfo.path}` : "";
          const pathInstruction = fileInfo.path
            ? "\nUse this exact verified path in your final answer; do not repeat a directory from the filename argument."
            : "";
          sendToolResult();
          return `✅ Created ${fileInfo.filename} (${fileInfo.sizeKb} KB) — available for download.${savedAt}${pathInstruction}`;
        } catch (parseErr) {
          logger.error(`[callToolHooked] APERIO_FILE parse failed: ${parseErr.message}`);
        }
      }
      if (WRITE_TOOLS.has(name) && typeof result === "string" && !result.startsWith("❌") && !confirmTokenIn(result)) {
        const args = callArgs;
        const targetPath = args?.path;
        if (typeof targetPath === "string" && targetPath) {
          try {
            const v = await validateWrittenFile(targetPath);
            if (!v.ok) {
              logger.warn(`[callToolHooked] post-write ${v.lang} validation failed for ${targetPath}: ${v.message}`);
              recordFailure("postWriteValidation", `${v.lang} ${targetPath}: ${v.message}`);
              sendToolResult();
              if (failures.count >= TOOL_FAILURE_BUDGET) return budgetMessage();
              return (
                `${result}\n\n` +
                `⚠️ POST-WRITE VALIDATION FAILED — ${v.lang} parse error in ${targetPath}:\n${v.message}\n\n` +
                `The file was written but is no longer valid ${v.lang}. ` +
                `Read it back with read_file, identify the corruption (often a misplaced quote, escaped character, or truncated string), ` +
                `and fix it with edit_file (targeted replacement) before continuing. Your next tool call must repair the file; do not call the generator or claim success until syntax_check passes. Do NOT tell the user the change succeeded.`
              );
            }
          } catch (err) {
            logger.error(`[callToolHooked] validator threw for ${targetPath}: ${err.message}`);
          }
        }
      }
      if (name === "write_file" && ok && generatedArtifactIntent && typeof callArgs.path === "string") {
        const scratch = getActiveScratchDir()?.replace(/[\\/]+$/, "").replace(/\\/g, "/");
        const normalizedPath = callArgs.path.replace(/\\/g, "/");
        if (scratch && normalizedPath.startsWith(`${scratch}/`) && RUNNER_SCRIPT_EXT.test(normalizedPath) && typeof modelResult === "string") {
          const runner = /\.py$/i.test(normalizedPath) ? "run_python_script" : "run_node_script";
          modelResult +=
            `\n\n⚠️ INTERMEDIATE GENERATOR ONLY — the user requested a rendered document/presentation, not this source file. ` +
            `Your next step is to execute it with ${runner}, verify the requested output exists and is valid, and only then finish the turn. ` +
            `Do not present this script as the completed deliverable.`;
        }
      }
      if ((name === "run_node_script" || name === "run_python_script") && typeof result === "string") {
        const markerMatch = result.match(/APERIO_PPTX:(\{[^\n]*\})/);
        if (markerMatch) {
          try {
            const info = JSON.parse(markerMatch[1]);
            if (info?.path) {
              if (!existsSync(info.path)) {
                logger.error(`[callToolHooked] APERIO_PPTX claims ${info.path} but it is not on disk`);
                recordFailure("pptxFileMissing", info.path);
                sendToolResult();
                if (failures.count >= TOOL_FAILURE_BUDGET) return budgetMessage();
                return `❌ Script printed APERIO_PPTX marker for ${info.path} but the file does NOT exist on disk. Do not tell the user the file was created. Investigate stderr above and retry.\n\n${result}`;
              }
              const st = statSync(info.path);
              if (st.size !== info.size) {
                logger.warn(`[callToolHooked] APERIO_PPTX size mismatch ${info.path}: marker=${info.size} disk=${st.size}`);
              }
              if (info.path.toLowerCase().endsWith(".pptx") && (info.action === "pack" || info.action === "verify")) {
                artifactLifecycle.recordPptxVerification(info);
                surfaceArtifact(info.path);
              }
            }
          } catch (parseErr) {
            logger.error(`[callToolHooked] APERIO_PPTX parse failed: ${parseErr.message}`);
          }
        }
        surfaceScratchArtifacts();

        const scratchDir = getActiveScratchDir();
        if (scratchDir) modelResult = await linkScratchImages(modelResult, scratchDir);
      }
      if (name === "office_convert") surfaceScratchArtifacts();
      if (typeof result === "string") {
        const token = confirmTokenIn(result);
        if (token && CONFIRM_TOOLS.has(name)) {
          let label, summary, destructive = false;
          if (name === "delete_file") {
            const pathArg = callArgs.path || "";
            label = `Delete ${pathArg.split("/").pop() || pathArg}`;
            summary = `Target: ${pathArg}`;
            destructive = true;
          } else {
            const labelMatch = result.match(/^Action:\s*(.+)$/m);
            label = labelMatch ? labelMatch[1].trim() : "Confirm action";
            summary = result.split(/\nAction:/)[0].replace(/^📋.*\n+/, "").trim();
            destructive = name === "db_execute";
          }
          const change = changeIn(result);
          emitter.send({ type: "action_confirm_pending", token, label, summary, tool: name, destructive, ...(change ? { change } : {}) });
          emitter._confirmPending = true;
          sendToolResult();
          return `⚠️ Pending user confirmation: ${label}.\n\nA confirm button has been shown to the user (in the terminal, a token to reply with); the action runs when they confirm. STOP — do NOT call ${name} again and do NOT wait. End your turn now.`;
        }
      }

      const finalized = await finalizeToolResult(modelResult);
      sendToolResult(finalized.artifact);
      return finalized.text;
    }

    // ── Final-answer hallucination guard ────────────────────────────────────

    function sendCorrection(warning) {
      emitter.send({ type: "stream_start" });
      emitter.send({ type: "token", text: warning.trimStart() });
      emitter.send({ type: "stream_end", text: warning.trim() });
    }

    function verifyFileClaims(text) {
      const scratch = getActiveScratchDir();
      if (!scratch) return;
      const scratchFiles = new Map();
      for (const abs of listFilesRecursive(scratch)) {
        const rel = abs.slice(scratch.length + 1);
        const diskBasename = basename(abs);
        scratchFiles.set(diskBasename, rel);
        scratchFiles.set(diskBasename.replace(/^[0-9a-f]{8}-/i, ""), rel);
      }

      const present = new Set();
      const issues = new Map();
      const check = (name) => {
        const verified = verifiedArtifacts.get(name);
        if (verified?.path && existsSync(verified.path)) {
          present.add(name);
          return;
        }
        const diskName = scratchFiles.get(name);
        if (diskName) {
          const path = join(scratch, diskName);
          if (/\.pptx$/i.test(name)) {
            const status = artifactLifecycle.inspectPptx(path);
            if (!status.ok) {
              issues.set(name, status.reason);
              return;
            }
          }
          present.add(name);
          surfaceArtifact(path);
          return;
        }
        issues.set(name, "missing");
      };

      const VERB = "(?:created|saved|wrote|written|generated|produced|exported|converted|ready|available|located|placed|waiting)";
      const FILE = "([A-Za-z0-9][\\w.-]*\\.(?:pptx|pdf|docx|xlsx|xls|csv))";
      const VERB_THEN_FILE = new RegExp(`\\b${VERB}\\b[^\\n]*?${FILE}`, "gi");
      const AUX = "(?:(?:has|have) been|was|were|is|are|successfully)";
      const FILE_THEN_VERB = new RegExp(`${FILE}[\\s\`'")\\]*.,]*${AUX}\\s+(?:\\w+\\s+){0,2}${VERB}\\b`, "gi");
      for (const m of text.matchAll(VERB_THEN_FILE)) check(basename(m[1].trim()));
      for (const m of text.matchAll(FILE_THEN_VERB)) check(basename(m[1].trim()));
      const OUTPUT_PATH = /\bOutput\s+Path\s*:\s*[`'"]?(?:\.\/)?([A-Za-z0-9][\w.-]*\.(?:pptx|pdf|docx|xlsx|xls|csv))/gi;
      for (const m of text.matchAll(OUTPUT_PATH)) check(basename(m[1].trim()));

      const scratchEsc = scratch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const SCRATCH_PATH = new RegExp(`${scratchEsc}/[\\w./-]*\\.(?:pptx|pdf|docx|xlsx|xls|csv)`, "gi");
      for (const m of text.matchAll(SCRATCH_PATH)) {
        const name = basename(m[0]);
        if (!existsSync(m[0])) issues.set(name, "missing");
        else if (/\.pptx$/i.test(name)) {
          const status = artifactLifecycle.inspectPptx(m[0]);
          if (status.ok) present.add(name);
          else issues.set(name, status.reason);
        } else present.add(name);
      }

      for (const name of present) issues.delete(name);
      if (!issues.size) return;

      const missingList = [...issues].filter(([, reason]) => reason === "missing").map(([name]) => name);
      const unverifiedList = [...issues].filter(([, reason]) => reason !== "missing").map(([name]) => name);
      logger.warn(`[verifyFileClaims] invalid artifact claim(s): ${[...issues].map(([name, reason]) => `${name} (${reason})`).join(", ")}`);
      const clauses = [];
      if (missingList.length) {
        const list = missingList.map(n => `\`${n}\``).join(", ");
        clauses.push(`${list} ${missingList.length > 1 ? "are" : "is"} not actually in the workspace`);
      }
      if (unverifiedList.length) {
        const list = unverifiedList.map(n => `\`${n}\``).join(", ");
        const hasPendingRevision = unverifiedList.some(name => issues.get(name) === "latest-script-not-executed");
        clauses.push(hasPendingRevision
          ? `${list} cannot be claimed as complete because the latest script revision was not executed and verified`
          : `${list} exists but was not verified after generation`);
      }
      const warning =
        `\n\n⚠️ **Correction:** ${clauses.join("; ")}. ` +
        `Please disregard my earlier success claim.`;
      sendCorrection(warning);
    }

    function verifyCurrencyClaims(text) {
      if (typeof text !== "string" || !text) return;
      const NUM = "\\d[\\d,]*(?:\\.\\d+)?";
      const OUTER_RE = new RegExp(`(${NUM})[^\\d()\\n]{0,10}\\(([^()]{0,120})\\)`, "g");
      const TERM_RE = new RegExp(`(${NUM})\\s*([A-Z]{3})\\b`, "g");
      const toNumber = raw => {
        const n = Number(String(raw).replace(/,/g, ""));
        return Number.isFinite(n) ? n : null;
      };

      const blends = [];
      for (const m of text.matchAll(OUTER_RE)) {
        const outer = toNumber(m[1]);
        if (outer == null) continue;
        const terms = [...m[2].matchAll(TERM_RE)];
        if (terms.length < 2) continue;
        const amounts = terms.map(t => toNumber(t[1]));
        if (amounts.some(a => a == null)) continue;
        const currencies = new Set(terms.map(t => t[2].toUpperCase()));
        if (currencies.size < 2) continue; // same currency twice isn't a blend
        const sum = amounts.reduce((a, b) => a + b, 0);
        if (Math.abs(sum - outer) > 0.02) continue;
        blends.push(`${m[1].trim()} (${m[2].trim()})`);
      }
      if (!blends.length) return;

      logger.warn(`[verifyCurrencyClaims] blended-currency total(s) detected: ${blends.join("; ")}`);
      const list = blends.map(b => `\`${b}\``).join(", ");
      const warning =
        `\n\n⚠️ **Correction:** ${list} adds amounts in different currencies into ` +
        `one figure — that total is not valid, it implies a 1:1 exchange rate that ` +
        `was never applied. Please disregard it; only the separate per-currency ` +
        `totals are correct.`;
      sendCorrection(warning);
    }

    const toolGate = createToolGate({ recordFailure, callTool: callToolHooked, noTools: turnContext?.noTools === true });

    return {
      callToolHooked,
      offerTools: toolGate.offerTools,
      callOfferedTool: toolGate.callOfferedTool,
      surfaceArtifact,
      surfaceScratchArtifacts,
      flushDownloadCards,
      verifyFileClaims,
      verifyCurrencyClaims,
      toolSeq: { get value() { return toolSeq; } },
      // Shared allocator for provider loops that synthesize their own
      // tool_start/tool_result cards alongside callToolHooked in the same
      // turn (claude-code's built-in-tool bridge — its Aperio tools already
      // go through callToolHooked above and share this same counter). Two
      // independent counters would both start at 1 and collide on the
      // frontend's seq-keyed card map.
      nextToolSeq: () => ++toolSeq,
      workflowSequence,
      activeScopes,
      redactionMap,
      absorbRedaction,
      setActiveSearchScopes(scopes, userQuery = "") {
        activeScopes.length = 0;
        activeScopes.push(...scopes);
        scopeUserQuery = userQuery;
      },
      failures,
      taint,
      safetyMiddlewareNames: TOOL_SAFETY_MIDDLEWARE_NAMES,
      hasOffloadedArtifacts: () => offloadedArtifactIds.size > 0,
    };
  };
}
