// mcp/tools/memory.js
import { z } from "zod";
import {
  rememberHandler,
  recallHandler,
  updateMemoryHandler,
  forgetHandler,
  backfillHandler,
  dedupHandler,
  proposeMemoryHandler,
} from "../../lib/handlers/memory/memoryHandlers.js";
import { MEMORY_TYPES } from "../../db/importRules.js";
import { registerTools, noteEditFields, noteFilterFields } from "./shared/register.js";

const memoryType = () => z.enum([...MEMORY_TYPES]);
const memoryId = () => z.string().describe("The memory id (a UUID) from recall.");

// Pre-bind handlers to avoid recreating functions on every register call
const createBoundHandlers = (ctx) => ({
  remember: (args) => rememberHandler(ctx, args),
  recall: (args) => recallHandler(ctx, args),
  update: (args) => updateMemoryHandler(ctx, args),
  forget: (args) => forgetHandler(ctx, args),
  backfill: (args) => backfillHandler(ctx, args),
  dedup: (args) => dedupHandler(ctx, args),
  propose: (args) => proposeMemoryHandler(ctx, args),
});

// ─── Tool definitions (DRY schema + handler binding) ─────────────────────────
const TOOLS = [
  {
    name: "remember",
    description: "Save a memory about the user or their work. For time-bound information set expires_at: 1–7 days for today's context, 7–30 for a sprint, 30–90 for a temporary decision; omit it for lasting facts. Notes about yourself go to self_remember.",
    schema: {
      type: memoryType().optional().describe("Category. Defaults to 'fact'; pick the best fit, don't ask the user."),
      title: z.string(),
      content: z.string(),
      tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe("1=normal (default), 2=sensitive (withheld from cloud providers), 3=private (never leaves the machine)."),
      tags: z.array(z.string()).optional(),
      importance: z.number().min(1).max(5).optional(),
      expires_at: z.string().optional().describe("ISO 8601 expiry time. Omit for lasting memories."),
      lang: z.string().optional().describe("BCP-47 locale. Default 'en'."),
      confidence: z.number().min(0).max(1).optional().describe("Default 1.0; ~0.6 for inferred patterns."),
      source: z.string().optional().describe("Set by the system; do not pass."),
    },
    getHandler: (handlers) => handlers.remember,
  },
  {
    name: "propose_memory",
    description: "Propose a memory for the user to approve in their inbox. Use this when you find something worth saving on your own; use remember only when the user asks you to remember something.",
    schema: {
      type: memoryType().optional().describe("Category. Defaults to 'fact'."),
      title: z.string(),
      content: z.string(),
      tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe("1=normal, 2=sensitive, 3=private."),
      tags: z.array(z.string()).optional(),
      importance: z.number().min(1).max(5).optional(),
      confidence: z.number().min(0).max(1).optional().describe("Default 1.0; ~0.6 for inferred patterns."),
      lang: z.string().optional().describe("BCP-47 locale. Default 'en'."),
    },
    getHandler: (handlers) => handlers.propose,
  },
  {
    name: "recall",
    description: "Search memories — the user's source of truth. Uses semantic similarity when a query is provided, falls back to full-text. The most important memories are preloaded at session start; call this when you need more.",
    schema: {
      query: z.string().optional(),
      type: memoryType().optional(),
      ...noteFilterFields(),
      min_score: z.number().min(0).max(1).optional().describe("Semantic mode: drop results below this similarity."),
      lang: z.string().optional().describe("BCP-47 locale for full-text search. Default 'en'."),
      maxTier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe("Highest sensitivity tier to return. Default 3 (all)."),
      as_of: z.string().optional().describe("ISO 8601 time for point-in-time recall. Omit for current memories."),
      order: z.enum(["importance", "recent"]).optional().describe("Order of the no-query listing. Default 'importance'."),
    },
    getHandler: (handlers) => handlers.recall,
  },
  {
    name: "update_memory",
    description: "Update an existing memory by ID. Creates a new version and tombstones the old one so history is preserved.",
    schema: {
      id: memoryId(),
      ...noteEditFields(),
      tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe("Raise the sensitivity: 2=sensitive, 3=private. It cannot be lowered here."),
    },
    getHandler: (handlers) => handlers.update,
  },
  {
    name: "forget",
    description: "Delete a memory from Aperio by ID.",
    schema: {
      id: memoryId(),
    },
    getHandler: (handlers) => handlers.forget,
  },
  {
    name: "backfill_embeddings",
    description: "Generate embeddings for all memories that don't have one yet.",
    schema: {
      limit: z.number().min(1).max(100).optional(),
    },
    getHandler: (handlers) => handlers.backfill,
  },
  {
    name: "deduplicate_memories",
    description: "Find near-duplicate memories using cosine similarity. dry_run=true (default) only reports; false merges.",
    schema: {
      threshold: z.number().min(0.5).max(1.0).optional(),
      dry_run: z.boolean().optional(),
    },
    getHandler: (handlers) => handlers.dedup,
  },
];

export function register(server, ctx) {
  registerTools(server, TOOLS, createBoundHandlers(ctx));
}
