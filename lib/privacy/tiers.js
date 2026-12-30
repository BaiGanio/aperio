const NORMAL_TIER = 1;

const SENSITIVE_TIER = 2;
const isLocalOnlyTag = (tag) => String(tag).toLowerCase() === "local-only";

export function savedTier(tier, tags) {
  const asked = Number(tier ?? NORMAL_TIER);
  return asked === NORMAL_TIER && (tags ?? []).some(isLocalOnlyTag) ? SENSITIVE_TIER : asked;
}

export const isPrivateTier = (tier) => Number(tier ?? NORMAL_TIER) > NORMAL_TIER;

export const shownTierLimit = (ctx) => (ctx.providerIsLocal === false ? NORMAL_TIER : 3);

export function mayShow(ctx, tier) {
  return Number(tier ?? NORMAL_TIER) <= shownTierLimit(ctx);
}
