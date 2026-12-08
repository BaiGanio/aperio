import { CONFIG, SECTIONS, UI_CATEGORIES } from "../config.js";
import { configSettingKey, sourceFor, configLocked, envLayerValue, isConfigLocked } from "../config-resolver.js";
import { llamacppCtxStatus } from "../providers/index.js";
import { parseEnvFile, unmanagedFields, shadowedEnvKeys, isSet, IMPORTED_SECTION } from "../config-sync.js";
import logger from "../helpers/logger.js";

function configWarnings({ fileEnv = {}, settings = {}, locked = false } = {}) {
  const warnings = [];
  for (const s of shadowedEnvKeys({ fileEnv, settings, locked })) {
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

      const fields = CONFIG.map((e) => {
        const dbRaw    = settings[configSettingKey(e.key)];
        const envLayer = envLayerValue(e.key);
        const keyLocked = isConfigLocked(e.key);
        const source   = sourceFor({ envPresent: isSet(envLayer), dbSet: isSet(dbRaw), tier0: e.tier === 0, locked });

        const base = {
          key:      e.key,
          section:  e.section,
          category: e.category,
          advanced: e.advanced,
          type:     e.type,
          tier:     e.tier,
          editable: (e.editable ?? (e.tier === 1)) && !keyLocked,
          secret:   e.type === "secret",
          options:  e.options || null,
          help:     e.help || "",
          example:  e.example ?? "",
          default:  e.default ?? "",
        };

        if (e.type === "secret") {
          return { ...base, configured: isSet(dbRaw) || isSet(process.env[e.key]), source };
        }

        const shown = { locked: envLayer, db: dbRaw, env: envLayer }[source] ?? process.env[e.key];
        const value = isSet(shown) ? String(shown) : String(e.default ?? "");
        return { ...base, value, source };
      });

      const imported = unmanagedFields(fileEnv);
      for (const f of imported) {
        const dbRaw = settings[configSettingKey(f.key)];
        if (isConfigLocked(f.key)) { f.editable = false; f.source = "locked"; }
        else if (f.secret) f.configured = f.configured || isSet(dbRaw);
        else if (isSet(dbRaw)) { f.value = String(dbRaw); f.source = "db"; }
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
