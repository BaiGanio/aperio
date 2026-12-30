const NORMALISED_PX = 896 * 896;
const LOCAL_IMAGE_TOKENS = 1024;
const GEMINI_IMAGE_TOKENS = 256;
const PIXELS_PER_TOKEN = 750;

export function imageTokenEstimate(providerName) {
  if (providerName === "llamacpp") return LOCAL_IMAGE_TOKENS;
  if (providerName === "gemini") return GEMINI_IMAGE_TOKENS;
  return Math.round(NORMALISED_PX / PIXELS_PER_TOKEN);
}
