// @ts-check
// public/lib/stream-prefix-guard.js - hold a short leading prefix before an answer
// becomes visible (spec S3.3 §2.6). Ported as is from v1
// public/scripts/stream-prefix-guard.js (archive/v1-final), as an ES module.
// It gives the server time to classify and retract a text-form tool call
// (L-M05) without flashing its raw syntax in the chat.

export const PROBE_CHARS = 48;

/** @param {string} text */
export function isSuspiciousLeadingContent(text) {
  const leading = String(text || '').trimStart();
  if (!leading) return false;

  if (/^[<{[]/.test(leading)) return true;
  if (/^(?:calling|invoking|running|executing)\b/i.test(leading)) return true;
  if (/^(?:i['’]?ll|i\s+will|i['’]?m|i\s+am|i\s+need\s+to|let\s+me|let['’]?s)\s+(?:now\s+)?(?:call|calling|invoke|invoking|use|using|run|running|execute|executing)\b/i.test(leading)) return true;

  const firstLine = leading.split(/\r?\n/, 1)[0].trim();
  return /^[a-z][a-z0-9-]*(?:_[a-z0-9-]+)+$/i.test(firstLine);
}

/** @param {string} text */
export function shouldHoldLeadingContent(text) {
  const value = String(text || '');
  const leading = value.trimStart();
  if (!leading) return true;
  if (isSuspiciousLeadingContent(value)) return true;
  return leading.length < PROBE_CHARS && !/\r?\n/.test(leading);
}
