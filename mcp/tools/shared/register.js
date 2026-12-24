import { z } from "zod";

export function registerTools(server, tools, handlers, { passthrough = false } = {}) {
  for (const tool of tools) {
    const schema = z.object(tool.schema);
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: passthrough ? schema.passthrough() : schema },
      tool.getHandler(handlers),
    );
  }
}

export const noteEditFields = () => ({
  title: z.string().optional(),
  content: z.string().optional(),
  tags: z.array(z.string()).optional(),
  importance: z.number().min(1).max(5).optional(),
});

export const noteFilterFields = () => ({
  tags: z.array(z.string()).optional(),
  limit: z.number().min(1).max(50).optional(),
  search_mode: z.enum(["semantic", "fulltext", "auto"]).optional(),
});
