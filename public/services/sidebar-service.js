// @ts-check
// public/services/sidebar-service.js - the sidebar's open / closed state (spec S3.4b,
// decision 1a). Wide screens: open / closed is saved in localStorage, so it survives a
// reload; the closed groups too. Phones: a drawer, closed at load, never saved.
// No storage, a storage that throws, or junk in it: open, nothing closed. No DOM.

import { GROUP_ORDER } from '../lib/memory-groups.js';

const KEY_OPEN = 'aperio.sidebar.open';
const KEY_CLOSED = 'aperio.sidebar.closed';

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {{ open: boolean, drawer: boolean, closed: string[], expanded: string[] }} Sidebar */
/** @typedef {{ getItem(k: string): string | null, setItem(k: string, v: string): void }} StorageLike */
/** @typedef {{ toggle(narrow: boolean): void, closeDrawer(): void, toggleGroup(type: string): void, showMore(type: string): void }} SidebarApi */

/** @param {StorageLike | null} storage @param {string} key */
function read(storage, key) {
  try {
    return storage?.getItem(key) ?? null;
  } catch (err) {
    console.warn('[sidebar] storage read failed: ' + /** @type {Error} */ (err).message);
    return null;
  }
}

/** @param {StorageLike | null} storage @param {string} key @param {string} value */
function save(storage, key, value) {
  try {
    storage?.setItem(key, value);
  } catch (err) {
    console.warn('[sidebar] storage write failed: ' + /** @type {Error} */ (err).message);
  }
}

/** Only known type names come back from storage (bounded, AP6). @param {string | null} raw @returns {string[]} */
function closedFrom(raw) {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? GROUP_ORDER.filter((t) => v.includes(t)) : [];
  } catch (err) {
    console.warn('[sidebar] ignored bad saved groups: ' + /** @type {Error} */ (err).message);
    return [];
  }
}

/**
 * @param {{ store: Store, storage: StorageLike | null }} deps
 * @returns {SidebarApi}
 */
export function createSidebarService({ store, storage }) {
  /** @type {Sidebar} */
  const initial = { open: read(storage, KEY_OPEN) !== 'false', drawer: false, closed: closedFrom(read(storage, KEY_CLOSED)), expanded: [] };
  store.set('sidebar', initial);
  const get = () => /** @type {Sidebar} */ (store.get('sidebar'));
  /** @param {Partial<Sidebar>} patch */
  const set = (patch) => store.set('sidebar', { ...get(), ...patch });
  /** @param {string[]} list @param {string} item */
  const flip = (list, item) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  return {
    toggle(narrow) {
      if (narrow) return set({ drawer: !get().drawer });
      const open = !get().open;
      set({ open });
      save(storage, KEY_OPEN, String(open));
    },
    closeDrawer() {
      if (get().drawer) set({ drawer: false });
    },
    toggleGroup(type) {
      const closed = flip(get().closed, type);
      set({ closed });
      save(storage, KEY_CLOSED, JSON.stringify(closed));
    },
    showMore(type) {
      const s = get();
      if (!s.expanded.includes(type)) set({ expanded: [...s.expanded, type].slice(-GROUP_ORDER.length * 2) });
    },
  };
}
