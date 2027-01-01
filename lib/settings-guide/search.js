import { SCREEN_PLACES, SECTION_PLACES } from "./places.js";

export const MAX_RESULTS = 5;
const WEAK_RESULT = 0.5;
const TYPO_MIN_LENGTH = 5;
const WEIGHT = { name: 3, context: 1, place: 2, activeProvider: 3, simple: 0.5, secret: 0.25 };

const STOP_WORDS = new Set(("a an and are at can do does for from get go how i in is it me my need of on or please put set setting " +
  "should that the this to turn up use want what when where which with you your find enter paste store").split(" "));

const FOREIGN_STEMS = [
  ["ключ", "key"], ["schlüssel", "key"], ["модел", "model"], ["modell", "model"], ["папк", "folder"], ["ordner", "folder"],
  ["език", "language"], ["sprache", "language"], ["глас", "voice"], ["stimme", "voice"], ["шрифт", "font"], ["schrift", "font"],
  ["тема", "theme"], ["datenbank", "database"], ["разрешен", "allowed"], ["erlaubt", "allowed"], ["умени", "skill"],
];

const singular = (word) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);
export const wordsOf = (text) => String(text ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(singular);
export const toEnglish = (word) => FOREIGN_STEMS.find(([stem]) => word.startsWith(stem))?.[1] ?? word;

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

function fixTypo(word, vocabulary) {
  if (word.length < TYPO_MIN_LENGTH || vocabulary.has(word)) return word;
  const limit = word.length < 8 ? 1 : 2;
  let best = { word, distance: limit + 1 };
  for (const known of vocabulary) {
    if (known.length < TYPO_MIN_LENGTH || Math.abs(known.length - word.length) > limit) continue;
    const distance = editDistance(word, known);
    if (distance < best.distance) best = { word: known, distance };
  }
  return best.word;
}

const hits = (query, words) => query.filter((word) => words.has(word)).length;

const PLACES = SCREEN_PLACES.map((place) => ({ place, words: new Set(wordsOf(`${place.path.join(" ")} ${place.words}`)) }));

function scoreField(field, query, provider) {
  const named = hits(query, field.names);
  const mentioned = hits(query.filter((word) => !field.names.has(word)), field.context);
  const score = named * WEIGHT.name + mentioned * WEIGHT.context;
  if (!score) return 0;
  return score
    + (named && provider && field.names.has(provider) ? WEIGHT.activeProvider : 0)
    + (field.entry.advanced ? 0 : WEIGHT.simple)
    + (named && field.entry.secret ? WEIGHT.secret : 0);
}

function withoutDoubles(found) {
  const places = found.flatMap(({ place }) => (place ? [place] : []));
  return found.filter(({ field }) => !field || !places.some(({ id, replaces = [] }) =>
    SECTION_PLACES[field.section] === id || replaces.includes(field.key)));
}

export function looksLikeKey(query) {
  return /^[A-Za-z][A-Za-z0-9]*(_[A-Za-z0-9]+)+$/.test(query);
}

export function findSettings(query, fields, { provider = "" } = {}) {
  const text = String(query ?? "").trim();
  const exact = fields.find((field) => field.key === text || (looksLikeKey(text) && field.key === text.toUpperCase()));
  if (exact) {
    return [{ field: exact }, ...PLACES.filter(({ place }) => place.goesWith?.includes(exact.key)).map(({ place }) => ({ place }))];
  }
  if (looksLikeKey(text)) return [];

  const indexed = fields.filter(({ deprecated }) => !deprecated).map((entry) => ({
    entry, names: new Set(wordsOf(entry.label)), context: new Set(wordsOf(`${entry.categoryTitle} ${entry.help}`)),
  }));
  const vocabulary = new Set([...indexed.flatMap(({ names }) => [...names]), ...PLACES.flatMap(({ words }) => [...words])]);
  const asked = wordsOf(text).map(toEnglish).filter((word) => !STOP_WORDS.has(word)).map((word) => fixTypo(word, vocabulary));
  const terms = [...new Set(asked)];

  const found = [
    ...PLACES.map(({ place, words }) => {
      const count = hits(terms, words);
      return { place, score: count ? count * WEIGHT.name + WEIGHT.place : 0 };
    }),
    ...indexed.map((field) => ({ field: field.entry, score: scoreField(field, terms, provider) })),
  ];
  const best = Math.max(...found.map(({ score }) => score));
  const strong = found.filter(({ score }) => score > 0 && score >= best * WEAK_RESULT).sort((a, b) => b.score - a.score);
  return withoutDoubles(strong).slice(0, MAX_RESULTS);
}
