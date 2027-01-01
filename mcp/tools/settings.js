import { z } from "zod";
import { guideSettings } from "../../lib/settings-guide/guide.js";
import { servesTerminal } from "../call-context.js";

export async function settingsHandler(ctx, { query }) {
  const settings = await ctx.store.getSettings();
  return { content: [{ type: "text", text: guideSettings({ query, settings, terminal: servesTerminal() }) }] };
}

export function register(server, ctx) {
  server.registerTool(
    "aperio_settings",
    {
      description: "Find where a setting of Aperio is and if it is set. Use it for every question about the settings or configuration of this app: API key, provider, model, language, theme, voice, allowed folders, database connection, .env. It gives the exact place in the app, the steps and the state. It only looks: it changes nothing, and it never shows a secret value.",
      inputSchema: z.object({
        query: z.string().min(1).max(200).describe("A few English words, for example \"API key\" or \"change model\", or an exact key such as DEEPSEEK_API_KEY. Never a key value."),
      }).strict(),
    },
    (args) => settingsHandler(ctx, args),
  );
}
