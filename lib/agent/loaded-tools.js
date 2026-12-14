export function createLoadedToolRegistry() {
  const byMessages = new WeakMap();

  function namesFor(messages) {
    return [...(byMessages.get(messages) ?? [])];
  }

  function load(messages, names) {
    const loaded = byMessages.get(messages) ?? new Set();
    const added = [...new Set(names)].filter(name => !loaded.has(name));
    for (const name of added) loaded.add(name);
    if (added.length) byMessages.set(messages, loaded);
    return added;
  }

  return { namesFor, load };
}
