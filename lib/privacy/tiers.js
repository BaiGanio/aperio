const NORMAL_TIER = 1;

export const isPrivateTier = (tier) => Number(tier ?? NORMAL_TIER) > NORMAL_TIER;

export function mayShow(ctx, tier) {
  return ctx.providerIsLocal !== false || !isPrivateTier(tier);
}
