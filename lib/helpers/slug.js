export function slugify(value, max = 40) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max);
}

export function stampedFileName(prefix, text, fallback) {
  const iso = new Date().toISOString().replace(/[:.]/g, "-");
  return `${prefix}-${iso}-${slugify(text) || fallback}.md`;
}
