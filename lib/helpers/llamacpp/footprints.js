const measured = new Map();

export function recordFootprint(model, ctx, gb) {
  if (!measured.has(model)) measured.set(model, new Map());
  measured.get(model).set(ctx, gb);
}

export function measuredFootprintGB(model, ctx) {
  const sizes = measured.get(model);
  if (!sizes) return null;
  const covering = [...sizes.keys()].filter(size => size >= ctx).sort((a, b) => a - b)[0];
  return covering === undefined ? null : sizes.get(covering);
}

export function forgetFootprints() {
  measured.clear();
}
