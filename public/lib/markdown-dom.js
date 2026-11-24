// @ts-check
// public/lib/markdown-dom.js - block tree -> DOM nodes (spec S3.3 §2.1).
// createElement, textContent and setAttribute only: no innerHTML, no HTML parsing.
// A link gets an http(s) href (checked by the parser), target=_blank and
// rel="noopener noreferrer". Alignment is a class, not a style attribute (CSP).

/** @typedef {import('./markdown-parse.js').Block} Block */
/** @typedef {import('./markdown-parse.js').Inline} Inline */

/**
 * @param {string} tag
 * @param {string} [className]
 */
function el(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

/**
 * @param {Inline[]} nodes
 * @returns {Node[]}
 */
export function renderInline(nodes) {
  /** @type {Node[]} */
  const out = [];
  for (const n of nodes) {
    if (n.type === 'text') out.push(document.createTextNode(n.text));
    else if (n.type === 'break') out.push(el('br'));
    else if (n.type === 'code') {
      const c = el('code');
      c.textContent = n.text;
      out.push(c);
    } else if (n.type === 'link') {
      const a = el('a');
      a.setAttribute('href', n.href);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      a.append(...renderInline(n.children));
      out.push(a);
    } else {
      const w = el(n.type === 'strong' ? 'strong' : 'em');
      w.append(...renderInline(n.children));
      out.push(w);
    }
  }
  return out;
}

/**
 * @param {Block[] | Omit<Block, 'end'>[]} blocks
 * @returns {Node[]}
 */
export function renderBlocks(blocks) {
  /** @type {Node[]} */
  const out = [];
  for (const b of /** @type {any[]} */ (blocks)) out.push(renderBlock(b));
  return out;
}

/** @param {any} b @returns {Node} */
function renderBlock(b) {
  switch (b.type) {
    case 'heading': {
      const h = el('h' + b.level);
      h.append(...renderInline(b.inline));
      return h;
    }
    case 'code': {
      const pre = el('pre', b.closed ? 'md-code' : 'md-code md-open');
      if (b.lang) pre.dataset.lang = b.lang;
      const code = el('code');
      code.textContent = b.text;
      pre.append(code);
      return pre;
    }
    case 'list': {
      const list = el(b.ordered ? 'ol' : 'ul');
      if (b.ordered && b.start !== 1) list.setAttribute('start', String(b.start));
      for (const item of b.items) {
        const li = el('li');
        li.append(...renderInline(item.inline), ...renderBlocks(item.children));
        list.append(li);
      }
      return list;
    }
    case 'quote': {
      const q = el('blockquote');
      q.append(...renderBlocks(b.blocks));
      return q;
    }
    case 'table': {
      const wrap = el('div', 'md-table');
      const table = el('table');
      const head = el('thead');
      const hr = el('tr');
      b.header.forEach((/** @type {Inline[]} */ cell, /** @type {number} */ k) => hr.append(cellEl('th', cell, b.align[k])));
      head.append(hr);
      const body = el('tbody');
      for (const row of b.rows) {
        const tr = el('tr');
        row.forEach((/** @type {Inline[]} */ cell, /** @type {number} */ k) => tr.append(cellEl('td', cell, b.align[k])));
        body.append(tr);
      }
      table.append(head, body);
      wrap.append(table);
      return wrap;
    }
    case 'rule':
      return el('hr');
    default: {
      const p = el('p');
      p.append(...renderInline(b.inline));
      return p;
    }
  }
}

/**
 * @param {string} tag @param {Inline[]} inline @param {string | null | undefined} align
 */
function cellEl(tag, inline, align) {
  const c = el(tag, align ? 'align-' + align : undefined);
  c.append(...renderInline(inline));
  return c;
}
