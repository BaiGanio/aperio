export function createIndexStatus(countKeys) {
  const fields = Object.keys(countKeys);
  const state = {
    enabled: false,
    phase: 'idle',
    startedAt: null,
    completedAt: null,
    roots: [],
    error: null,
  };

  const read = (counts, field, fallback) => {
    for (const key of countKeys[field]) {
      if (counts?.[key] != null) return counts[key];
    }
    return fallback;
  };
  const newRoot = (path) => ({ path, phase: 'pending', ...Object.fromEntries(fields.map(f => [f, 0])), error: null });
  const findRoot = (path) => state.roots.find(r => r.path === path);

  return {
    get() {
      return JSON.parse(JSON.stringify(state));
    },
    markEnabled(roots) {
      state.enabled = true;
      state.phase = 'indexing';
      state.startedAt = new Date().toISOString();
      state.roots = roots.map(newRoot);
    },
    markRootStarted(path) {
      const r = findRoot(path);
      if (r) r.phase = 'indexing';
    },
    markRootProgress(path, counts) {
      const r = findRoot(path);
      if (!r || r.phase === 'ready') return;
      for (const f of fields) r[f] = read(counts, f, r[f]);
    },
    markRootDone(path, counts) {
      const r = findRoot(path);
      if (!r) return;
      r.phase = 'ready';
      for (const f of fields) r[f] = read(counts, f, 0);
    },
    markRootError(path, err) {
      const r = findRoot(path);
      if (r) { r.phase = 'error'; r.error = err?.message ?? String(err); }
      state.error = err?.message ?? String(err);
    },
    removeRoot(path) {
      state.roots = state.roots.filter(r => r.path !== path);
    },
    markAllDone() {
      const anyError  = state.roots.some(r => r.phase === 'error');
      const anyActive = state.roots.some(r => r.phase === 'pending' || r.phase === 'indexing');
      state.phase = anyError ? 'error' : anyActive ? 'indexing' : 'ready';
      if (!anyActive) state.completedAt = new Date().toISOString();
    },
    addRoot(path) {
      if (findRoot(path)) return;
      state.roots.push(newRoot(path));
      state.enabled = true;
      state.phase = 'indexing';
      if (!state.startedAt) state.startedAt = new Date().toISOString();
      state.completedAt = null;
    },
  };
}
