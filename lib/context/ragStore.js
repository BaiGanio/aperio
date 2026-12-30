import { configNumber } from "../config.js";
import { chunkText } from "../docgraph/chunk.js";
import { cosineSimilarity } from "../helpers/vectorMath.js";
import { mayEmbed } from "../helpers/embeddings.js";
import { significantWords } from "../handlers/extraction/matchHandlers.js";
import { isTurnStart } from "./trim.js";

const MIN_TURN_CHARS = 10;
const MAX_PIECES_PER_TURN = 32;
const MIN_SCORE = 0.3;
const EARLIER_CONTEXT_HEADER =
  "## Relevant earlier context\n" +
  "The following exchanges from earlier in this conversation were compressed but are relevant to the current question:";

function extractText(msg) {
  if (typeof msg.content === "string") return msg.content.trim();
  if (!Array.isArray(msg.content)) return "";
  return msg.content
    .filter(b => b.type === "text")
    .map(b => b.text || "")
    .join(" ")
    .trim();
}

function turnTexts(messages) {
  const turns = [];
  for (const msg of messages) {
    if (isTurnStart(msg)) turns.push({ question: extractText(msg), answers: [] });
    else if (msg.role === "assistant" && turns.length) turns.at(-1).answers.push(extractText(msg));
  }
  return turns.flatMap(({ question, answers }) => {
    const answer = answers.filter(Boolean).join("\n");
    if (!question || question.length + answer.length < MIN_TURN_CHARS) return [];
    return [answer ? `User: ${question}\nAssistant: ${answer}` : `User: ${question}`];
  });
}

const wordsOf = (text) => significantWords(text, { max: Infinity });

function sharedWordScore(queryWords, text) {
  if (!queryWords.length) return 0;
  const words = new Set(wordsOf(text));
  return queryWords.filter(word => words.has(word)).length / queryWords.length;
}

async function pieceScorer(query, generateEmbedding) {
  if (!mayEmbed("chat")) {
    const queryWords = wordsOf(query);
    return piece => sharedWordScore(queryWords, piece.text);
  }
  const queryEmbedding = await generateEmbedding(query, "query");
  return queryEmbedding
    ? piece => piece.embedding ? cosineSimilarity(queryEmbedding, piece.embedding) : 0
    : null;
}

export function createRagStore() {
  const turns = [];
  let pending = Promise.resolve();
  let closed = false;

  async function piecesOf(text, generateEmbedding) {
    const pieces = [];
    for (const { text: piece } of chunkText(text).slice(0, MAX_PIECES_PER_TURN)) {
      if (closed) return [];
      const embeddable = mayEmbed("chat");
      const embedding = embeddable ? await generateEmbedding(piece, "document") : null;
      if (!embeddable || embedding) pieces.push({ text: piece, embedding });
    }
    return pieces;
  }

  async function addTurns(texts, generateEmbedding) {
    for (const text of texts) {
      if (closed) return;
      if (turns.some(turn => turn.text === text)) continue;
      const pieces = await piecesOf(text, generateEmbedding);
      if (!pieces.length || closed) continue;
      turns.push({ text, pieces });
      const excess = turns.length - configNumber("CONTEXT_RAG_MAX_PAIRS");
      if (excess > 0) turns.splice(0, excess);
    }
  }

  async function retrieve(query, generateEmbedding, topK = 3) {
    await pending;
    if (turns.length === 0) return [];
    const scoreOf = await pieceScorer(query, generateEmbedding);
    if (!scoreOf) return [];
    return turns
      .flatMap(turn => turn.pieces)
      .map(piece => ({ text: piece.text, score: scoreOf(piece) }))
      .filter(piece => piece.score > MIN_SCORE)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
      .map(piece => piece.text);
  }

  return {
    index(messages, generateEmbedding) {
      const texts = turnTexts(messages).slice(-configNumber("CONTEXT_RAG_MAX_PAIRS"));
      const run = pending.then(() => addTurns(texts, generateEmbedding));
      pending = run.catch(() => {});
      return run;
    },

    retrieve,

    async earlierContext(query, generateEmbedding) {
      if (!query?.trim()) return [];
      const found = await retrieve(query, generateEmbedding);
      return found.length ? [`${EARLIER_CONTEXT_HEADER}\n\n${found.join("\n\n---\n\n")}`] : [];
    },

    close() {
      closed = true;
      turns.length = 0;
    },

    get size() { return turns.length; },
  };
}
