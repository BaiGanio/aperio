export function readCookie(header, name) {
  if (!header) return null;
  const prefix = `${name}=`;
  const pair = header.split(";").map((part) => part.trimStart()).find((part) => part.startsWith(prefix));
  if (!pair) return null;
  try {
    return decodeURIComponent(pair.slice(prefix.length));
  } catch {
    return null;
  }
}
