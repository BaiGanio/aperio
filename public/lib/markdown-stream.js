// @ts-check
// public/lib/markdown-stream.js - render a streaming answer in linear time
// (spec S3.3 §2.2, decision 1a). v1 re-rendered the whole answer every frame
// (16k chars: ~3.1 s of render time). Here a finished block is rendered once and
// frozen; only the open tail is re-rendered.
//
// Safe freezing: parse only complete lines (up to the last "\n"), and freeze every
// block but the last. A block is frozen only once a later block has started on a
// complete line, so more text can no longer change it (tests/ui/markdown-stream.test.js).

import { parseBlocks } from './markdown-parse.js';
import { renderBlocks } from './markdown-dom.js';

/**
 * How far the text can be frozen, given it is already frozen up to `frozenEnd`.
 * @param {string} text
 * @param {number} frozenEnd
 * @returns {number}
 */
export function freezePoint(text, frozenEnd) {
  const lastNewline = text.lastIndexOf('\n');
  if (lastNewline < frozenEnd) return frozenEnd;
  const blocks = parseBlocks(text.slice(frozenEnd, lastNewline + 1));
  if (blocks.length < 2) return frozenEnd;
  return frozenEnd + blocks[blocks.length - 2].end;
}

/**
 * A view over one growing answer. update(text, done) may be called every frame.
 * @param {HTMLElement} host
 * @returns {{ update(text: string, done: boolean): void }}
 */
export function createStreamView(host) {
  const frozen = document.createElement('div');
  frozen.className = 'md-frozen';
  const live = document.createElement('div');
  live.className = 'md-live';
  host.append(frozen, live);
  let frozenEnd = 0;

  return {
    update(text, done) {
      if (text.length < frozenEnd) {
        // the text was replaced, not extended: start over
        frozen.replaceChildren();
        frozenEnd = 0;
      }
      const next = done ? text.length : freezePoint(text, frozenEnd);
      if (next > frozenEnd) {
        frozen.append(...renderBlocks(parseBlocks(text.slice(frozenEnd, next))));
        frozenEnd = next;
      }
      live.replaceChildren(...renderBlocks(parseBlocks(text.slice(frozenEnd))));
    },
  };
}
