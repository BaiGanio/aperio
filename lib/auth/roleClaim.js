function readClaim(claims, path) {
  if (claims === null || typeof claims !== "object") return undefined;
  if (Object.hasOwn(claims, path)) return claims[path];
  for (let dot = path.indexOf("."); dot !== -1; dot = path.indexOf(".", dot + 1)) {
    const head = path.slice(0, dot);
    if (!Object.hasOwn(claims, head)) continue;
    const found = readClaim(claims[head], path.slice(dot + 1));
    if (found !== undefined) return found;
  }
  return undefined;
}

export function keycloakRoleClaim(clientId) {
  return `resource_access.${clientId}.roles`;
}

export function hasRole(claims, path, role) {
  return [readClaim(claims, path)].flat().includes(role);
}
