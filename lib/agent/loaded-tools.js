export function createLoadedToolRegistry() {
  const byMessages = new WeakMap();

  function entriesFor(messages) {
    return byMessages.get(messages) ?? new Map();
  }

  function namesFor(messages) {
    return [...entriesFor(messages).keys()];
  }

  function loadedAt(messages, turnNum) {
    return [...entriesFor(messages)].filter(([, turn]) => turn === turnNum).map(([name]) => name);
  }

  function load(messages, names, turnNum) {
    const entries = entriesFor(messages);
    const added = [...new Set(names)].filter(name => !entries.has(name));
    if (!added.length) return [];
    for (const name of added) entries.set(name, turnNum);
    byMessages.set(messages, entries);
    return added;
  }

  return { namesFor, loadedAt, load };
}
