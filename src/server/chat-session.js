// src/server/chat-session.js - one session per socket (spec S2.14 §2.4).
//
// All per-socket state lives in the one object made here: { id, conv, active,
// turnId }. v1 spread it over ~15 `let`s in a 769-line closure. close() frees it.
// One turn at a time server-wide (llama has one slot, §4.3): the shared `gate`
// says who holds it; a second chat gets `busy`. No supersede queue (dropped).

import { randomUUID } from 'node:crypto';

/** The memory table's messages (S3.4). With no desk wired they answer not_ready. */
const MEMORY_TYPES = new Set(['memories_list', 'memory_update', 'memory_delete']);
/** The settings dialog's messages (S3.5). With no desk wired they answer not_ready. */
const SETTING_TYPES = new Set(['settings_list', 'setting_save']);
const BUSY_WRITE = 'Aperio is answering. Edit and delete are off until the turn ends.';
/** ws-schema caps error.message at 2000 chars; a longer one would make encodeServerFrame throw. */
const MESSAGE_MAX = 2000;

/** @typedef {{ holder: object | null, done: Promise<void> | null }} TurnGate */

/** @returns {TurnGate} */
export function createTurnGate() {
  return { holder: null, done: null };
}

/**
 * @typedef {{ list(): Promise<{ rows: object[], total: number }>,
 *   update(id: string, content: string): Promise<{ ok: boolean, error?: string }>,
 *   remove(id: string): Promise<{ ok: boolean, error?: string }> }} MemoryDesk
 */

/**
 * @typedef {{ list(): Promise<{ rows: object[], precedence: string }>,
 *   save(key: string, value: string): Promise<{ ok: boolean, error?: string }> }} SettingsDesk
 */

/**
 * @param {{ runner: { newConversation: () => any, runTurn: Function }, gate: TurnGate,
 *   send: (msg: Record<string, unknown>) => void, log: { error: Function, info?: Function },
 *   memories?: MemoryDesk, settings?: SettingsDesk }} opts
 */
export function createChatSession({ runner, gate, send, log, memories, settings }) {
  const session = {
    id: randomUUID(),
    conv: runner.newConversation(),
    /** @type {AbortController | null} */
    active: null,
    /** @type {string | null} */
    turnId: null,
    closed: false,
  };

  /** @param {Record<string, unknown>} msg  a frame already checked by parseClientFrame */
  function handle(msg) {
    if (session.closed) return;
    if (msg.type === 'chat') return void chat(/** @type {string} */ (msg.turnId), /** @type {string} */ (msg.text));
    if (msg.type === 'stop') return stop(/** @type {string | undefined} */ (msg.turnId));
    if (MEMORY_TYPES.has(/** @type {string} */ (msg.type))) {
      if (!memories) return send({ type: 'error', code: 'not_ready', message: `${msg.type} is not available yet` });
      if (msg.type === 'memories_list') return void listMemories();
      return void writeMemory(msg);
    }
    if (SETTING_TYPES.has(/** @type {string} */ (msg.type))) {
      if (!settings) return send({ type: 'error', code: 'not_ready', message: `${msg.type} is not available yet` });
      if (msg.type === 'settings_list') return void listSettings();
      return void saveSetting(/** @type {string} */ (msg.key), /** @type {string} */ (msg.value));
    }
    log.error(`[session] no handler for ${msg.type}`);
  }

  async function chat(turnId, text) {
    if (gate.holder) {
      send({ type: 'error', turnId, code: 'busy', message: 'Another turn is running. Wait for it, or stop it.' });
      send({ type: 'turn_complete', turnId, status: 'error' });
      return;
    }
    const ac = new AbortController();
    let release;
    gate.holder = session;
    gate.done = new Promise((resolve) => { release = resolve; });
    session.active = ac;
    session.turnId = turnId;
    let completed = false;
    const emit = (e) => {
      if (e.type === 'turn_complete') completed = true;
      send({ ...e, turnId });
    };
    try {
      await runner.runTurn(session.conv, text, { emit, signal: ac.signal });
    } catch (err) {
      log.error(`[session ${session.id}] turn ${turnId} failed: ${err.message}`);
      send({ type: 'error', turnId, code: 'turn_failed', message: clip(err.message) });
      if (!completed) send({ type: 'turn_complete', turnId, status: 'error' });
    } finally {
      session.active = null;
      session.turnId = null;
      gate.holder = null;
      gate.done = null;
      release();
    }
  }

  /** Send unless the socket is gone (a late answer after close is dropped). */
  const reply = (msg) => { if (!session.closed) send(msg); };

  /** Any store failure is logged and sent (v1 only logged it, AP5). */
  function failed(what, err) {
    log.error(`[session ${session.id}] ${what} failed: ${err.message}`);
    reply({ type: 'error', code: 'memory_failed', message: clip(`${what} failed: ${err.message}`) });
  }

  async function listMemories() {
    try {
      const { rows, total } = await memories.list();
      reply({ type: 'memories', rows, total });
    } catch (err) {
      failed('Loading memories', err);
    }
  }

  /**
   * One writer at a time (decision 1a): a table write waits for no one - it is
   * refused while a turn runs, and it holds the gate while it runs, so a chat that
   * arrives meanwhile gets busy. The model never edits a row the user is deleting.
   */
  async function writeMemory(msg) {
    if (gate.holder) return reply({ type: 'error', code: 'memory_busy', message: BUSY_WRITE });
    let release;
    gate.holder = session;
    gate.done = new Promise((resolve) => { release = resolve; });
    let result = null;
    try {
      const id = /** @type {string} */ (msg.id);
      result = msg.type === 'memory_update'
        ? await memories.update(id, /** @type {string} */ (msg.content))
        : await memories.remove(id);
    } catch (err) {
      failed(msg.type === 'memory_update' ? 'Saving the memory' : 'Deleting the memory', err);
    } finally {
      gate.holder = null;
      gate.done = null;
      release();
    }
    if (!result) return;
    if (!result.ok) return reply({ type: 'error', code: 'memory_rejected', message: clip(result.error ?? 'Refused.') });
    await listMemories();
  }

  /** A settings failure is logged and sent, like a memory one (AP5). */
  function settingFailed(what, err) {
    log.error(`[session ${session.id}] ${what} failed: ${err.message}`);
    reply({ type: 'error', code: 'setting_failed', message: clip(`${what} failed: ${err.message}`) });
  }

  async function listSettings() {
    let out;
    try {
      out = await settings.list();
    } catch (err) {
      return settingFailed('Loading settings', err);
    }
    reply({ type: 'settings', rows: out.rows, precedence: out.precedence });
  }

  /**
   * S3.5 §2.8: a save is allowed while a turn runs. It changes only the Settings DB,
   * which the app reads at the next start, so it cannot touch the running turn.
   * It does not take the turn gate.
   */
  async function saveSetting(key, value) {
    let result;
    try {
      result = await settings.save(key, value);
    } catch (err) {
      return settingFailed('Saving the setting', err);
    }
    if (!result.ok) return reply({ type: 'error', code: 'setting_rejected', message: clip(result.error ?? 'Refused.') });
    await listSettings();
  }

  /** A stop for another turn id is ignored; a stop with no id stops the running turn. */
  function stop(turnId) {
    if (!session.active) return;
    if (turnId !== undefined && turnId !== session.turnId) return;
    session.active.abort();
  }

  /** Socket closed: abort the turn, keep nothing. */
  function close() {
    if (session.closed) return;
    session.closed = true;
    session.active?.abort();
    session.conv.history.length = 0;
    session.conv.recallSession?.reset();
  }

  return { id: session.id, handle, close, isBusy: () => session.active !== null };
}

/** @param {unknown} message */
export function clip(message) {
  const s = String(message ?? '');
  return s.length > MESSAGE_MAX ? `${s.slice(0, MESSAGE_MAX - 1)}…` : s;
}
