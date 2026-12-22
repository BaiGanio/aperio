const zeroUsage = () => ({ input_tokens: 0, output_tokens: 0, thinking_tokens: 0 });

// Both timeouts below come from user-editable settings and are used as timer
// durations. parseInt yields NaN for anything nonnumeric (or empty), and a NaN
// duration makes setTimeout fire immediately while NaN arithmetic poisons every
// remaining-budget subtraction — the read loop would spin on the same pending
// read forever instead of ever reporting a stalled stream. A value that is not
// a usable number falls back to the documented default rather than propagating.
const msSetting = (raw, fallback, min = 1) => {
  const parsed = parseInt(raw ?? "", 10);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
};

const streamIdleTimeoutMs = () => msSetting(process.env.LLAMACPP_STREAM_IDLE_TIMEOUT_MS, 120000);
// The wait ended before the read did — re-evaluate the guards and wait again
// on the SAME pending read. Not an outcome by itself: the loop decides whether
// that means a stalled connection, a thinking cutoff, or just a slow chunk.
const STREAM_TIMER_WAKE = Symbol("stream-timer-wake");
const STREAM_READ_PENDING = Symbol("stream-read-pending");

// Grace granted when the thinking cutoff comes due while the tail of an SSE
// line is still buffered. That fragment may be the first piece of a real
// answer — split `data:` lines are routine here (see this.sseBuffer) — and
// cutting off now would discard it, because processLine never ran on the
// partial line and the cutoff path deliberately skips the trailing-buffer
// flush. Bounded rather than open-ended so a stream whose reads habitually
// end mid-line cannot starve the guard indefinitely.
const PARTIAL_LINE_GRACE_MS = 5000;

const thinkingTimeoutSetting = () => msSetting(process.env.LLAMACPP_THINKING_TIMEOUT_MS, 180000, 0);

// Waits on an ALREADY-ISSUED read for at most `ms`. The read promise is owned
// by the caller and reused across wake-ups: calling reader.read() again while
// a previous call is still pending queues a second request against the same
// reader, and the abandoned first one silently swallows a chunk.
async function waitForRead(pending, ms) {
  let timer;
  const wake = new Promise(resolve => { timer = setTimeout(() => resolve(STREAM_TIMER_WAKE), ms); });
  try {
    return await Promise.race([pending, wake]);
  } finally {
    clearTimeout(timer);
  }
}

// Non-blocking look at a read that may have settled in the same turn the
// wake-up timer fired. Promise.race attaches to `pending` first, so a read
// that is already settled wins the tie against an immediately-resolved
// promise — data that arrived is taken instead of being discarded by the
// cutoff decision that follows.
const peekRead = (pending) => Promise.race([pending, Promise.resolve(STREAM_READ_PENDING)]);

// Generic OpenAI-compatible SSE stream reader — shared by any provider speaking
// the /v1/chat/completions protocol (originally written for Ollama; llama.cpp's
// llama-server exposes the same wire format, plus a `timings` block on the
// final chunk that Ollama doesn't send).
export class LlamaCppStreamHandler {
  constructor(response, emitter, reasoningAdapter, callTool, provider, suppressThinking = false, thinkingTimeoutMs = thinkingTimeoutSetting()) {
    this.response = response; this.emitter = emitter; this.adapter = reasoningAdapter;
    this.callTool = callTool; this.provider = provider;
    this.thinkingTimeoutMs = Number.isFinite(thinkingTimeoutMs) && thinkingTimeoutMs > 0 ? thinkingTimeoutMs : 0;
    this.fullText = ""; this.reasoningContent = ""; this.toolCalls = [];
    this.tokenBuffer = ""; this.mightBeToolCall = false;
    this.reasoningSeen = false;
    this.streamError = null;
    this.adapterState = reasoningAdapter.createState(suppressThinking); this.detectedThinking = false;
    this.streamUsage = zeroUsage();
    this.timings = null;
    this.sseBuffer = "";
    this.thinkingTimedOut = false;
    this.reasoningStartMs = null;
    this.cutoffDeferredSince = null;
  }
  // Marks reasoning-equivalent activity exactly once, capturing when it
  // first started. Called from both the native-field path and the resolved
  // inline-adapter path (a real reasoning_token event) below, so every
  // CONFIRMED shape of "the model is thinking" anchors the same deadline.
  _markReasoningSeen() {
    if (!this.reasoningSeen) { this.reasoningSeen = true; this.reasoningStartMs = Date.now(); }
  }
  // Whether the thinking guard can still fire on this turn: a budget is set,
  // reasoning has actually started, and the turn still has nothing to show
  // for it. Checked before every wait as well as before every read, so the
  // wait is never bounded by a deadline that can no longer matter (which
  // would wake the loop forever once an answer had arrived).
  _thinkingGuardActive() {
    return !!this.thinkingTimeoutMs && this.reasoningStartMs !== null
      && this.toolCalls.length === 0 && !this.adapter.stripReasoning(this.fullText).trim();
  }
  // True once the whole thinking budget is spent with nothing to show for it.
  // A due cutoff is held back while a partial SSE line sits in the buffer,
  // for at most PARTIAL_LINE_GRACE_MS.
  _thinkingCutoffDue() {
    // Any state that is not a due cutoff also clears a held-back one, so a
    // stale deferral can never expire retroactively on a later turn of the loop.
    if (!this._thinkingGuardActive() || Date.now() - this.reasoningStartMs < this.thinkingTimeoutMs) { this.cutoffDeferredSince = null; return false; }
    if (!this.sseBuffer) return true;
    if (this.cutoffDeferredSince === null) this.cutoffDeferredSince = Date.now();
    return Date.now() - this.cutoffDeferredSince >= PARTIAL_LINE_GRACE_MS;
  }
  // How long the next wait may block. The idle timeout is the ceiling, but a
  // pending thinking deadline (or the grace holding one back) cuts it short —
  // otherwise a single read could stay pending for the full idle timeout past
  // the deadline, and sparse reasoning chunks arriving just under that
  // interval would stretch a 180s thinking budget to nearly 300s.
  _nextWaitMs(idleRemainingMs) {
    let wait = idleRemainingMs;
    if (this._thinkingGuardActive()) {
      const deadline = this.cutoffDeferredSince !== null
        ? this.cutoffDeferredSince + PARTIAL_LINE_GRACE_MS
        : this.reasoningStartMs + this.thinkingTimeoutMs;
      wait = Math.min(wait, deadline - Date.now());
    }
    // Both deadlines are re-checked at the top of the loop before this runs,
    // so neither remainder is ever negative here; the floor is belt-and-braces.
    return Math.max(wait, 1);
  }
  async process() {
    const reader = this.response.body.getReader();
    const decoder = new TextDecoder();
    this.emitter.send({ type: "stream_start" });
    let pendingRead = null;
    const idleTimeoutMs = streamIdleTimeoutMs();
    let idleRemainingMs = idleTimeoutMs;
    const take = (result) => {
      pendingRead = null;
      idleRemainingMs = idleTimeoutMs;
      if (result.done) return true;
      return this.processChunk(decoder.decode(result.value, { stream: true }));
    };
    while (true) {
      if (idleRemainingMs <= 0) {
        this.streamError = `stream stalled — no data received for ${idleTimeoutMs / 1000}s`;
        reader.cancel?.()?.catch(() => {});
        break;
      }
      if (this._thinkingCutoffDue()) {
        this.thinkingTimedOut = true;
        if (this.reasoningSeen) this.emitter.send({ type: "reasoning_done", stopped_after_ms: this.thinkingTimeoutMs });
        reader.cancel?.()?.catch(() => {});
        break;
      }
      if (!pendingRead) pendingRead = reader.read();
      const waitMs = this._nextWaitMs(idleRemainingMs);
      const result = await waitForRead(pendingRead, waitMs);
      if (result !== STREAM_TIMER_WAKE) { if (take(result)) break; continue; }
      idleRemainingMs -= waitMs;
      const settled = await peekRead(pendingRead);
      if (settled !== STREAM_READ_PENDING && take(settled)) break;
    }
    if (!this.thinkingTimedOut) {
      if (this.sseBuffer) { const last = this.sseBuffer; this.sseBuffer = ""; this.processLine(last); }
      this.flushAdapter();
    }
    return { text: this.fullText, toolCalls: this.toolCalls, cleanText: this.adapter.stripReasoning(this.fullText), reasoningContent: this.reasoningContent || null };
  }
  processChunk(chunk) {
    this.sseBuffer += chunk;
    let nlIdx;
    // Only consume up to the last newline; keep the (possibly partial) remainder
    // buffered until the next chunk completes it.
    while ((nlIdx = this.sseBuffer.indexOf("\n")) !== -1) {
      const line = this.sseBuffer.slice(0, nlIdx);
      this.sseBuffer = this.sseBuffer.slice(nlIdx + 1);
      if (this.processLine(line)) return true;
    }
    return false;
  }
  processLine(line) {
    if (!line.startsWith("data: ")) return false;
    const data = line.slice(6).trim();
    if (data === "[DONE]") return true;
    let parsed;
    try { parsed = JSON.parse(data); } catch { return false; }
    // A mid-stream error object carries no `choices`/`delta`, so the token path
    // below would silently drop it. Capture the message and end the stream so
    // the caller can report it verbatim.
    if (parsed.error) { this.streamError = parsed.error?.message || parsed.error?.type || "unknown streaming error"; return true; }
    if (parsed.usage) this.streamUsage = { input_tokens: parsed.usage.prompt_tokens ?? 0, output_tokens: parsed.usage.completion_tokens ?? 0, thinking_tokens: parsed.usage.completion_tokens_details?.reasoning_tokens ?? 0 };
    if (parsed.timings) this.timings = parsed.timings;
    const delta = parsed.choices?.[0]?.delta;
    if (!delta) return false;
    this.processDelta(delta);
    return false;
  }
  processDelta(delta) {
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const i = tc.index ?? 0;
        if (!this.toolCalls[i]) this.toolCalls[i] = { id: "", name: "", args: "" };
        if (tc.id) this.toolCalls[i].id = tc.id;
        if (tc.function?.name) this.toolCalls[i].name = tc.function.name;
        if (tc.function?.arguments) this.toolCalls[i].args += tc.function.arguments;
      }
      this.mightBeToolCall = true; return;
    }
    if (delta.reasoning_content) { this.reasoningContent += delta.reasoning_content; this._markReasoningSeen(); }
    if (delta.reasoning) { this.reasoningContent += delta.reasoning; this._markReasoningSeen(); }
    if (!this.adapter.thinks && (delta.reasoning || delta.reasoning_content)) this.detectedThinking = true;
    const { contentToken } = this.adapter.processDelta(delta, this.adapterState, (o) => {
      if (o.type === "reasoning_token" && o.text) this._markReasoningSeen();
      this.emitter.send(o);
    });
    // Deliberately NOT marked as reasoning: a headless inline block (a chat
    // template pre-fills <think>, so content starts inside it with no opening
    // tag) holds every chunk in the splitter's speculative buffer and fires
    // no event until </think> arrives — but that unresolved state is
    // observably identical to an ordinary tag-free answer that simply hasn't
    // finished yet. Treating it as confirmed reasoning would let this
    // destructive (cancel + discard) guard cut off and discard a legitimate
    // slow answer; there is no signal available here to tell the two apart
    // before the stream ends. See id/reference/tech-debt.md "Runaway
    // reasoning" for why this was tried and reverted.
    if (contentToken) { this.fullText += contentToken; if (this.mightBeToolCall) this.tokenBuffer += contentToken; else this.emitter.send({ type: "token", text: contentToken }); }
  }
  flushAdapter() { if (typeof this.adapter.flushState === "function") { const flushed = this.adapter.flushState(this.adapterState); if (flushed) { this.fullText += flushed; if (this.mightBeToolCall) this.tokenBuffer += flushed; else this.emitter.send({ type: "token", text: flushed }); } } }
  flushRemainingTokenBuffer() { if (this.tokenBuffer) { this.emitter.send({ type: "stream_start" }); this.emitter.send({ type: "token", text: this.tokenBuffer }); this.tokenBuffer = ""; } }
  // A real native tool call fired, so whatever content streamed alongside/after
  // it (buffered rather than shown live, in case it turned out to be tool-call
  // syntax leaking into the content field) is the model's genuine preamble —
  // e.g. "Let me write the script and execute it." trailing off mid-word right
  // where the tool_calls delta began. Unlike flushRemainingTokenBuffer(), a
  // bubble is already streaming here (the text before the buffering kicked in
  // was sent live), so this appends via a plain token event rather than
  // restarting the stream.
  flushBufferedContent() { if (this.tokenBuffer) { this.emitter.send({ type: "token", text: this.tokenBuffer }); this.tokenBuffer = ""; } }
}
