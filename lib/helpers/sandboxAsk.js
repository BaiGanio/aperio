export const SANDBOX_ASK_TOOLS = new Set(["run_node_script", "run_python_script", "run_shell"]);
export const SANDBOX_ASK_CHOICES = new Set(["once", "folder", "deny"]);
export const SANDBOX_ASK_TOKEN = /^sbx_[a-f0-9]{12}$/;
export const NET_ASK_MARK = "APERIO_NET_ASK:";
export const NET_ASK_CHOICES = new Set(["once", "always", "deny"]);
export const NET_ASK_ID = /^net_[a-f0-9]{12}$/;

export function readNetAsk(message) {
  if (typeof message !== "string" || !message.startsWith(NET_ASK_MARK)) return null;
  try {
    const ask = JSON.parse(message.slice(NET_ASK_MARK.length));
    return NET_ASK_ID.test(ask?.id) && typeof ask.host === "string" ? { id: ask.id, host: ask.host, port: ask.port ?? null } : null;
  } catch {
    return null;
  }
}
const MARKER = "APERIO_SANDBOX_ASK:";

export function sandboxAskTrailer({ token, paths, folder, kind = "files", target = null }) {
  return `\n\nToken: ${token}\n${MARKER}${JSON.stringify({ token, kind, paths, folder, target })}`;
}

export function readSandboxAsk(text) {
  if (typeof text !== "string") return null;
  const at = text.lastIndexOf(`\n${MARKER}`);
  if (at === -1 || text.indexOf("\n", at + 1) !== -1) return null;
  try {
    const ask = JSON.parse(text.slice(at + 1 + MARKER.length));
    const kind = ask?.kind === "run" ? "run" : "files";
    if (!SANDBOX_ASK_TOKEN.test(ask?.token) || !Array.isArray(ask.paths) || (kind === "files" && !ask.paths.length)) return null;
    const output = text.slice(0, at).replace(/\n*Token: sbx_[a-f0-9]{12}\s*$/, "");
    return {
      token: ask.token,
      kind,
      paths: ask.paths,
      folder: typeof ask.folder === "string" ? ask.folder : null,
      target: typeof ask.target === "string" ? ask.target : null,
      output,
    };
  } catch {
    return null;
  }
}
