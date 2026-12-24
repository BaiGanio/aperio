import { createAreaReporter } from "./area-json.js";

const GROUP_LABELS = {
  agent: "Agent",
  attachments: "Attachments",
  codegraph: "Code Graph",
  context: "Context",
  db: "Database",
  "db-connect": "DB Connect",
  docgraph: "Doc Graph",
  drivers: "Drivers",
  emitters: "Emitters",
  handlers: "Handlers",
  helpers: "Helpers",
  lib: "Lib",
  lite: "Lite",
  privacy: "Privacy",
  providers: "Providers",
  public: "Public",
  "real-app": "Real App",
  reporters: "Reporters",
  security: "Security",
  services: "Services",
  skills: "Skills",
  streaming: "Streaming",
  terminal: "Terminal",
  tools: "Tools",
  utils: "Utils",
  wiki: "Wiki",
  workers: "Workers",
};

export const createUnitReporter = () => createAreaReporter({ area: "unit", labels: GROUP_LABELS });

export default createUnitReporter();
