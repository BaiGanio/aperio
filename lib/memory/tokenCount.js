export const CHARS_PER_TOKEN = 3;

const RATIO_MIN = 0.5;
const RATIO_MAX = 1.5;
const RATIO_WEIGHT = 0.5;

export function scaleTokens(tokens, scale = 1) {
  return Math.ceil(tokens * scale);
}

export function estimateTokens(text, scale = 1) {
  return scaleTokens(String(text ?? "").length / CHARS_PER_TOKEN, scale);
}

function cutOutsidePair(text, index) {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff ? index + 1 : index;
}

export function headTailByTokens(text, headTokens, tailTokens, scale = 1) {
  const total = estimateTokens(text, scale);
  if (total <= headTokens + tailTokens) return { head: text, tail: "", omitted: 0 };
  const charsPerToken = CHARS_PER_TOKEN / scale;
  const headEnd = cutOutsidePair(text, Math.floor(headTokens * charsPerToken));
  const tailStart = cutOutsidePair(text, text.length - Math.floor(tailTokens * charsPerToken));
  return {
    head: text.slice(0, headEnd),
    tail: tailTokens > 0 ? text.slice(tailStart) : "",
    omitted: total - headTokens - tailTokens,
  };
}

export function createTokenCalibration() {
  let ratio = 1;
  let samples = 0;
  let pendingGuess = 0;
  return {
    get ratio() { return ratio; },
    expect(guess) {
      pendingGuess = guess > 0 ? guess : 0;
    },
    observe(real) {
      const guess = pendingGuess;
      pendingGuess = 0;
      if (!(guess > 0) || !(real > 0)) return null;
      const predicted = scaleTokens(guess, ratio);
      const sample = real / guess;
      const next = samples === 0 ? sample : ratio + (sample - ratio) * RATIO_WEIGHT;
      ratio = Math.min(RATIO_MAX, Math.max(RATIO_MIN, next));
      samples++;
      return { real, guess, predicted, sample, ratio };
    },
  };
}
