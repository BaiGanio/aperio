import { createAreaReporter } from "./area-json.js";

const GROUP_LABELS = {
  routes:  "Routes",
  db:      "Database",
  store:   "Store",
  mcp:     "MCP",
  skills:  "Skills",
  handlers:"Handlers",
  context: "Context",
  tools:   "Tools",
  agent:   "Agent",
  workers: "Workers",
  helpers: "Helpers",
  scripts: "Scripts",
  public:  "Public",
  docs:    "Docs",
  e2e:     "E2E",
  vms:     "VMs",
  "db-connect":"DB Connect",
  codegraph:"Code Graph",
  docgraph:"Doc Graph",
};

export const createIntegrationReporter = () => createAreaReporter({ area: "integration", labels: GROUP_LABELS });

export default createIntegrationReporter();
