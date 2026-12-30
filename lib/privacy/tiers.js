const NORMAL_TIER = 1;

export const isPrivateTier = (tier) => Number(tier ?? NORMAL_TIER) > NORMAL_TIER;

export const shownTierLimit = (ctx) => (ctx.providerIsLocal === false ? NORMAL_TIER : 3);

export function mayShow(ctx, tier) {
  return Number(tier ?? NORMAL_TIER) <= shownTierLimit(ctx);
}
