import { CONFIRMABLE_TOOLS } from "../lib/helpers/confirmableTools.js";

const APPROVAL_FIELDS = ["confirmation_token", "confirmationToken", "token", "confirm", "auth_token"];
const REFUSAL = "❌ A tool call cannot approve an action. Nothing ran. The user approves it in Aperio: the card in the web window, or /pending in the terminal. End your turn now.";

export function refuseToolApprovals(server) {
  const registerTool = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) => {
    if (!CONFIRMABLE_TOOLS.has(name)) return registerTool(name, config, handler);
    return registerTool(name, config, async (args, ...rest) => {
      if (APPROVAL_FIELDS.some((field) => args?.[field])) {
        return { isError: true, content: [{ type: "text", text: REFUSAL }] };
      }
      return handler(args, ...rest);
    });
  };
}
