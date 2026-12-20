import { loadAllowlist } from "../lib/routes/paths.js";
import { refreshLiveConfig } from "../lib/config-resolver.js";

async function refreshAllowedFolders(store) {
  const saved = await store.getSetting?.("allowed-paths");
  if (Array.isArray(saved?.paths)) await loadAllowlist(store);
}

export function refreshSettingsBeforeTools(server, store) {
  const registerTool = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) =>
    registerTool(name, config, async (...args) => {
      await refreshAllowedFolders(store);
      await refreshLiveConfig(store);
      return handler(...args);
    });
}
