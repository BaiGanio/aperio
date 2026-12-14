const NONE = Object.freeze(new Set());

export function createLoadedToolRegistry() {
  const byMessages = new WeakMap();

  function namesFor(messages) {
    return byMessages.get(messages) ?? NONE;
  }

  function load(messages, names) {
    const current = namesFor(messages);
    const added = [...new Set(names)].filter(name => !current.has(name));
    if (added.length) byMessages.set(messages, new Set([...current, ...added]));
    return added;
  }

  return { namesFor, load };
}
