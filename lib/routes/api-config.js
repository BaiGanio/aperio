import { SECTIONS, UI_CATEGORIES } from "../config.js";
import { readSettingFields, settingLabel } from "../config-fields.js";
import { configSettingKey, configValueProblem, configLocked, isConfigLocked } from "../config-resolver.js";
import { llamacppCtxStatus } from "../providers/index.js";
import { parseEnvFile, unmanagedFields, shadowedEnvKeys, isSet, IMPORTED_SECTION } from "../config-sync.js";
import logger from "../helpers/logger.js";

function configWarnings({ fileEnv = {}, settings = {}, locked = false } = {}) {
  const warnings = [];
  const used = ({ key, dbValue }) => !configValueProblem(key, dbValue);
  for (const s of shadowedEnvKeys({ fileEnv, settings, locked }).filter(used)) {
    const values = s.secret
      ? ` to a different value than the one saved in Settings, and the Settings value wins`
      : `=${s.envValue}, but the value saved in Settings (${s.dbValue}) wins`;
    warnings.push({
      level: "info",
      shadowed: true,
      keys: [s.key],
      message: `Your .env sets ${s.key}${values}. To make .env win again, change that .env line and restart.`,
    });
  }
  if (String(process.env.AI_PROVIDER || "").toLowerCase() === "llamacpp") {
    const ctx = llamacppCtxStatus();
    if (ctx.mismatch) {
      warnings.push({
        level: "warning",
        keys: ["LLAMACPP_CTX", "LLAMACPP_SERVE_CTX"],
        message:
          `LLAMACPP_CTX (${ctx.assumed}) is larger than the server's ` +
          `LLAMACPP_SERVE_CTX (${ctx.real}). Aperio clamps its context math to ` +
          `${ctx.real} to avoid silently truncating prompts. Raise ` +
          `LLAMACPP_SERVE_CTX to match, or lower LLAMACPP_CTX.`,
      });
    }
  }
  return warnings;
}

export function mountConfigRoutes(router, { store, envPath } = {}) {
  router.get("/config/schema", async (_req, res) => {
    try {
      const settings = await store.getSettings();
      const fileEnv  = parseEnvFile(envPath);
      const locked   = configLocked();
      const fields   = readSettingFields(settings);

      const imported = unmanagedFields(fileEnv);
      for (const f of imported) {
        f.label = settingLabel(f.key);
        const dbRaw = settings[configSettingKey(f.key)];
        if (isConfigLocked(f.key)) { f.editable = false; f.source = "locked"; }
        else if (f.secret) f.configured = f.configured || isSet(dbRaw);
        else if (isSet(dbRaw) && f.editable) { f.value = String(dbRaw); f.source = "db"; }
      }
      const sections = imported.length ? [...SECTIONS, IMPORTED_SECTION] : SECTIONS;

      res.json({
        sections,
        categories: UI_CATEGORIES,
        fields: [...fields, ...imported],
        precedence: locked ? "env" : "db",
        warnings: configWarnings({ fileEnv, settings, locked }),
      });
    } catch (err) {
      logger.error("GET /api/config/schema error:", err);
      res.status(500).json({ error: err.message });
    }
  });
}
