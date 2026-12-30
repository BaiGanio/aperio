// In-memory RAG store for a single WebSocket session.
//
// When context is compressed (summarized), detailed message pairs are indexed
// here so they remain retrievable even after being removed from the live
// messages array. On each turn, relevant past exchanges are retrieved and
// injected into the system prompt so the model retains access to specific
// details that would otherwise be permanently lost.

import { configNumber } from "../config.js";
import { cosineSimilarity } from "../helpers/vectorMath.js";
import { mayEmbed } from "../helpers/embeddings.js";
import { significantWords } from "../handlers/extraction/matchHandlers.js";

function extractText(msg) {
  if (typeof msg.content === "string") return msg.content.trim();
  if (!Array.isArray(msg.content)) return "";
  return msg.content
    .filter(b => b.type === "text")
    .map(b => b.text || "")
    .join(" ")
    .trim();
}

const wordsOf = (text) => significantWords(text, { max: Infinity });

function sharedWordScore(queryWords, text) {
  if (!queryWords.length) return 0;
  const words = new Set(wordsOf(text));
  return queryWords.filter(word => words.has(word)).length / queryWords.length;
}

async function chunkScorer(query, generateEmbedding) {
  if (!mayEmbed("chat")) {
    const queryWords = wordsOf(query);
    return chunk => sharedWordScore(queryWords, chunk.text);
  }
  const queryEmbedding = await generateEmbedding(query, "query");
  return queryEmbedding
    ? chunk => chunk.embedding ? cosineSimilarity(queryEmbedding, chunk.embedding) : 0
    : null;
}

export function createRagStore() {
  const chunks = [];

  return {
    async index(messages, generateEmbedding) {
      for (let i = 0; i < messages.length - 1; i++) {
        const u = messages[i];
        const a = messages[i + 1];
        if (u.role !== "user" || a.role !== "assistant") continue;
        const uText = extractText(u);
        const aText = extractText(a);
        i++;
        if (!uText || !aText || uText.length + aText.length < 50) continue;
        const text = `User: ${uText}\nAssistant: ${aText}`;
        if (chunks.some(c => c.text === text)) continue;
        const embeddable = mayEmbed("chat");
        const embedding = embeddable ? await generateEmbedding(text, "document") : null;
        if (embeddable && !embedding) continue;
        chunks.push({ text, embedding });
        const excess = chunks.length - configNumber("CONTEXT_RAG_MAX_PAIRS");
        if (excess > 0) chunks.splice(0, excess);
      }
    },

    async retrieve(query, generateEmbedding, topK = 3) {
      if (chunks.length === 0) return [];
      const scoreOf = await chunkScorer(query, generateEmbedding);
      if (!scoreOf) return [];
      return chunks
        .map(c => ({ text: c.text, score: scoreOf(c) }))
        .filter(c => c.score > 0.3)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK)
        .map(c => c.text);
    },

    get size() { return chunks.length; },
  };
}
