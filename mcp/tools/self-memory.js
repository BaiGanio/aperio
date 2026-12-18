// mcp/tools/self-memory.js
// The self-memory quad — the agent's OWN walled-off store. Parallel to
// mcp/tools/memory.js but against the self_memories table. Local-only: the
// handlers refuse on a cloud provider (the registration itself is unconditional
// so the tools always exist; the gate lives in the handler, like recall's
// local-only filter).
import { z } from "zod";
import {
  selfRememberHandler,
  selfRecallHandler,
  selfUpdateHandler,
  selfForgetHandler,
} from "../../lib/handlers/memory/selfMemoryHandlers.js";
import { registerTools, noteEditFields } from "./shared/register.js";

const createBoundHandlers = (ctx) => ({
  self_remember: (args) => selfRememberHandler(ctx, args),
  self_recall:   (args) => selfRecallHandler(ctx, args),
  self_update:   (args) => selfUpdateHandler(ctx, args),
  self_forget:   (args) => selfForgetHandler(ctx, args),
});

const TOOLS = [
  {
    name: "self_remember",
    description: "Save a note to YOUR OWN memory, separate from the user's: what you learn about working well here, your own observations. Write freely, no approval needed. Local-only, and the user's recall never sees it.",
    schema: {
      content: z.string(),
      title: z.string().optional().describe("Short label; derived from the content if omitted."),
      tags: z.array(z.string()).optional(),
      importance: z.number().min(1).max(5).optional(),
      lang: z.string().optional().describe("BCP-47 locale. Default 'en'."),
      confidence: z.number().min(0).max(1).optional().describe("Default 1.0; ~0.6 for tentative notes."),
    },
    getHandler: (h) => h.self_remember,
  },
  {
    name: "self_recall",
    description: "Search YOUR OWN notes, not the user's. Semantic with a query, full-text otherwise; no query lists your most important notes, which are already preloaded.",
    schema: {
      query: z.string().optional(),
      tags: z.array(z.string()).optional(),
      limit: z.number().min(1).max(50).optional(),
      search_mode: z.enum(["semantic", "fulltext", "auto"]).optional(),
      lang: z.string().optional().describe("BCP-47 locale for full-text search. Default 'en'."),
    },
    getHandler: (h) => h.self_recall,
  },
  {
    name: "self_update",
    description: "Revise one of your own notes by ID (in place). A self that can only accrete and never revise just hoards noise — prune and sharpen.",
    schema: {
      id: z.string().uuid(),
      ...noteEditFields(),
    },
    getHandler: (h) => h.self_update,
  },
  {
    name: "self_forget",
    description: "Delete one of your own notes by ID.",
    schema: {
      id: z.string().uuid(),
    },
    getHandler: (h) => h.self_forget,
  },
];

export function register(server, ctx) {
  registerTools(server, TOOLS, createBoundHandlers(ctx));
}
