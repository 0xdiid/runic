/** A game's XP curve: thresholds[0] is level 1, with zero XP. */
export interface ProgressionPolicy {
  thresholds: readonly number[];
  maxLevel?: number;
  maxXp?: number;
}
export interface Progression {
  xp: number;
  level: number;
  next: number | undefined;
}

/** Pure progression policy; level caps and XP caps are independent. */
export function levelProgress(xp: number, policy: ProgressionPolicy): Progression {
  const { thresholds } = policy;
  if (thresholds.length === 0 || thresholds[0] !== 0)
    throw new Error('A progression curve must start at zero XP for level 1.');
  for (let i = 1; i < thresholds.length; i++) {
    if (!Number.isSafeInteger(thresholds[i]) || thresholds[i] <= thresholds[i - 1])
      throw new Error('Progression thresholds must be strictly increasing safe integers.');
  }
  const limit = policy.maxLevel ?? thresholds.length;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > thresholds.length)
    throw new Error('The level cap must be within the progression curve.');
  if (policy.maxXp !== undefined && (!Number.isSafeInteger(policy.maxXp) || policy.maxXp < 0))
    throw new Error('The XP cap must be a nonnegative safe integer.');
  const earned = Math.min(Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0, policy.maxXp ?? Number.MAX_SAFE_INTEGER);
  let index = 0;
  while (index + 1 < limit && earned >= thresholds[index + 1]) index++;
  return { xp: earned, level: index + 1, next: index + 1 < limit ? thresholds[index + 1] : undefined };
}
