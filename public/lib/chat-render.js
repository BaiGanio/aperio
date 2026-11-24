// @ts-check
// public/lib/chat-render.js - one DOM view per chat message (spec S3.3 §2.6).
// createElement and textContent only. A view is made once per message id and
// updated in place when its message object changes.

import { createStreamView } from './markdown-stream.js';

/** @typedef {import('../state/chat-reducer.js').Message} Message */
/** @typedef {{ el: HTMLElement, msg: Message | null, update(m: Message): void }} MessageView */

/** @param {string} tag @param {string} [className] @param {string} [text] */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A short, safe summary of tool arguments: the title, else the first 60 chars. @param {unknown} args */
function argSummary(args) {
  if (!args || typeof args !== 'object') return '';
  const a = /** @type {Record<string, unknown>} */ (args);
  const s = typeof a.title === 'string' ? a.title : typeof a.query === 'string' ? a.query : typeof a.id === 'string' ? a.id : JSON.stringify(a);
  return s.length > 60 ? s.slice(0, 59) + '…' : s;
}

/** @param {any} m */
function noteText(m) {
  switch (m.note) {
    case 'recall': return 'Recalled ' + m.titles.length + ': ' + m.titles.join(' · ');
    case 'tool': {
      const mark = m.ok === null ? '…' : m.ok ? '✓' : '✗';
      const arg = argSummary(m.args);
      return m.name + (arg ? ' "' + arg + '"' : '') + ' ' + mark + (m.error ? ' ' + m.error : '');
    }
    case 'trimmed': return 'Older turns trimmed to fit the context (' + m.dropped + ' messages).';
    case 'error': return 'Error: ' + m.message;
    case 'lost': return 'Connection lost. The turn ended.';
    default: return '';
  }
}

/** @param {Message} first @returns {MessageView} */
export function createMessageView(first) {
  if (first.kind === 'user') {
    const node = el('div', 'msg msg-user');
    return { el: node, msg: null, update: (m) => { node.textContent = /** @type {any} */ (m).text; } };
  }
  if (first.kind === 'note') {
    const node = el('div', 'note note-' + first.note);
    return {
      el: node,
      msg: null,
      update(m) {
        const n = /** @type {any} */ (m);
        node.textContent = noteText(n);
        if (n.note === 'tool') node.dataset.ok = String(n.ok);
      },
    };
  }
  const node = el('div', 'msg msg-answer');
  const body = el('div', 'md');
  /** @type {HTMLDetailsElement | null} */
  let details = null;
  /** @type {HTMLElement | null} */
  let reasoningText = null;
  let wasOpen = false;
  const stream = createStreamView(body);
  node.append(body);
  return {
    el: node,
    msg: null,
    update(m) {
      const a = /** @type {import('../state/chat-reducer.js').AnswerMsg} */ (m);
      if (a.reasoning && !details) {
        details = /** @type {HTMLDetailsElement} */ (el('details', 'msg-reasoning'));
        details.append(el('summary', '', 'Reasoning'));
        reasoningText = el('pre', 'reasoning-text');
        details.append(reasoningText);
        node.prepend(details);
      }
      if (details && reasoningText) {
        reasoningText.textContent = a.reasoning;
        if (a.reasoningOpen !== wasOpen) details.open = a.reasoningOpen;
        wasOpen = a.reasoningOpen;
      }
      body.hidden = a.held || !a.text;
      if (!a.held) stream.update(a.text, a.done);
      node.classList.toggle('is-aborted', a.aborted);
    },
  };
}
