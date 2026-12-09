import { draftState, locationStateEdits } from "./stateTransactions";
import type { PaymentPlan } from "./engineProviders";
import type { Host } from './host';
import type { Player } from './player';
import type { Json } from './wire';
import { deepEqual, planSkillXp } from './runtime';
import { undoAll } from './transaction';
import { boundedKey } from './jsonSnapshot';

export const PENDING_XP_GRANTS = 'runic.pendingXpGrants';
export type XpGrant = {
  key: string;
  cumulative?: true;
  skill: number;
  amount: number;
  /** Original requested XP when the frozen adjusted award differs. */
  baseAmount?: number;
  source: 'combat' | 'skill' | 'quest' | 'other';
};

function valid(grant: XpGrant): boolean {
  if (!grant) return false;
  return boundedKey(grant.key) && Number.isSafeInteger(grant.skill) && grant.skill >= 0
    && Number.isFinite(grant.amount) && grant.amount >= 0 && Number.isSafeInteger(Math.round(grant.amount * 10))
    && ['combat', 'skill', 'quest', 'other'].includes(grant.source)
    && (grant.baseAmount === undefined || (Number.isFinite(grant.baseAmount) && grant.baseAmount >= 0 && Number.isSafeInteger(Math.round(grant.baseAmount * 10))))
    && (grant.cumulative === undefined || grant.cumulative === true);
}

function read(player: Player): XpGrant[] {
  const value = player.state.get(PENDING_XP_GRANTS);
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(grant => valid(grant as XpGrant)))
    throw new Error('Invalid pending XP grants');
  const grants = value as XpGrant[];
  if (new Set(grants.map(grant => grant.key)).size !== grants.length)
    throw new Error('Duplicate pending XP grant keys');
  return grants.map(grant => ({ ...grant }));
}

function write(player: Player, grants: readonly XpGrant[] | undefined): void {
  if (grants === undefined) player.state.delete(PENDING_XP_GRANTS);
  else player.state.set(PENDING_XP_GRANTS, grants.map(grant => ({ ...grant })) as Json);
  if (!deepEqual(player.state.get(PENDING_XP_GRANTS), grants)) throw new Error('Pending XP write rejected');
}

/** Stage frozen reward payloads in the same synchronous transaction as their
 * eligibility. Call rollback if any other state write rejects. No XP is sent here. */
export function prepareXpGrants(player: Player, additions: readonly Omit<XpGrant, 'baseAmount' | 'cumulative'>[]) {
  const pending = read(player);
  const extra: Record<number, number> = {};
  const unique = new Map<string, Omit<XpGrant, 'baseAmount' | 'cumulative'>>();
  for (const grant of additions) {
    if (!valid(grant) || 'baseAmount' in grant || 'cumulative' in grant) throw new Error('Invalid XP grant');
    const previous = unique.get(grant.key);
    if (previous && !deepEqual(previous, grant)) throw new Error('Conflicting XP grant keys');
    unique.set(grant.key, grant);
  }
  const frozen = [...unique.values()].map(grant => {
    const previous = pending.find(entry => entry.key === grant.key);
    if (previous) {
      if (previous.cumulative || previous.skill !== grant.skill || previous.source !== grant.source ||
          (previous.baseAmount ?? previous.amount) !== grant.amount) throw new Error('Conflicting pending XP grant');
      return previous;
    }
    const amount = Math.round(planSkillXp(player, grant.skill, grant.amount, grant.source, extra) * 10) / 10;
    extra[grant.skill] = (extra[grant.skill] ?? 0) + amount;
    return {...grant, amount, ...(amount !== grant.amount ? {baseAmount: grant.amount} : {})};
  });
  return prepareFrozenXpGrants(player, frozen);
}

function prepareFrozenXpGrants(player: Player, additions: readonly XpGrant[]) {
  const existed = player.state.has(PENDING_XP_GRANTS);
  const before = read(player);
  const next = before.map(grant => ({ ...grant }));
  for (const grant of additions) {
    if (!valid(grant)) throw new Error('Invalid XP grant');
    const previous = next.find(entry => entry.key === grant.key);
    if (previous && !deepEqual(previous, grant)) {
      if (!previous.cumulative || !grant.cumulative || previous.skill !== grant.skill || previous.source !== grant.source || grant.amount < previous.amount)
        throw new Error('Conflicting pending XP grant');
      Object.assign(previous, grant);
    }
    if (!previous) next.push({ ...grant });
  }
  return {
    commit() {
      if (!deepEqual(read(player), before)) throw new Error('Stale pending XP grants');
      if (additions.length) write(player, next);
    },
    rollback() { if (additions.length) write(player, existed ? before : undefined); },
  };
}

/** Retry explicitly queued grants only, never infer rewards from completed quests.
 * The native grant receipt makes a lost response or failed acknowledgement safe.
 * Failures stay queued; unrelated grants can still make progress. */
export function deliverXpGrants(player: Player, host: Host): boolean {
  let grants: XpGrant[];
  try { grants = read(player); }
  catch (error) { host.log.error?.(`Invalid XP grant journal for player ${player.id}: ${String(error)}`); return false; }
  let delivered = true;
  for (const grant of grants) {
    try {
      if (grant.cumulative) host.skills.grantXpTotal(player, grant.skill, grant.amount, { source: grant.source, grantKey: grant.key, ...(grant.baseAmount === undefined ? {} : {baseXp:grant.baseAmount}) });
      else host.skills.addXp(player, grant.skill, grant.amount, { source: grant.source, grantKey: grant.key, ...(grant.baseAmount === undefined ? {} : {baseXp:grant.baseAmount}) });
      const current = read(player);
      const pending = current.find(entry => entry.key === grant.key);
      if (pending && !deepEqual(pending, grant)) { delivered = false; continue; }
      const remaining = current.filter(entry => entry.key !== grant.key);
      write(player, remaining.length ? remaining : undefined);
    } catch (error) {
      delivered = false;
      host.log.error?.(`XP grant delivery or acknowledgement failed for ${grant.key}, player ${player.id}: ${String(error)}`);
    }
  }
  return delivered;
}


/** Repeated rewards use a bounded counter per source/skill and a coalescing
 * pending total. Commit/rollback this together with the action's other writes. */
export function prepareXpIncrements(player: Player, namespace: string,
  increments: readonly Omit<XpGrant, 'key' | 'cumulative' | 'baseAmount'>[]) {
  return prepareIncrements(player, player, namespace, increments);
}

function prepareIncrements(player: Player, policyPlayer: Player, namespace: string,
  increments: readonly Omit<XpGrant, 'key' | 'cumulative' | 'baseAmount'>[]) {
  const stateKey = `runic.xpIssued:${namespace}`;
  const raw = player.state.get(stateKey);
  if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) throw new Error('Invalid issued XP totals');
  const before = raw as Record<string, number> | undefined;
  const next = { ...before };
  const adjustedKey = `runic.xpAdjustedIssued:${namespace}`;
  const adjustedRaw = player.state.get(adjustedKey);
  if (adjustedRaw !== undefined && (!adjustedRaw || typeof adjustedRaw !== 'object' || Array.isArray(adjustedRaw))) throw new Error('Invalid adjusted XP totals');
  const adjustedBefore = adjustedRaw as Record<string, number> | undefined;
  const adjusted = {...adjustedBefore};
  const extra: Record<number, number> = {};
  const additions = new Map<string, XpGrant>();
  for (const increment of increments) {
    if ('baseAmount' in increment) throw new Error('Invalid XP increment');
    const key = `${increment.source}:${increment.skill}`;
    const grant: XpGrant = { ...increment, key: `${namespace}:${key}`, cumulative: true };
    if (!valid(grant)) throw new Error('Invalid XP increment');
    const previous = next[key] ?? 0;
    const total = previous + Math.round(increment.amount * 10);
    if (!Number.isSafeInteger(previous) || previous < 0 || !Number.isSafeInteger(total)) throw new Error('Issued XP total overflow');
    const priorAdjusted = adjusted[key] ?? previous;
    const award = Math.round(planSkillXp(policyPlayer, increment.skill, increment.amount, increment.source, extra) * 10);
    const adjustedTotal = priorAdjusted + award;
    if (!Number.isSafeInteger(priorAdjusted) || priorAdjusted < 0 || !Number.isSafeInteger(adjustedTotal)) throw new Error('Adjusted XP total overflow');
    extra[increment.skill] = (extra[increment.skill] ?? 0) + award / 10;
    next[key] = total;
    adjusted[key] = adjustedTotal;
    additions.set(key, { ...grant, amount: adjustedTotal / 10,
      ...(adjustedTotal !== total ? {baseAmount: total / 10} : {}) });
  }
  // Identity policies retain the historical save/transaction shape. Once an
  // adjusted stream exists, keep both counters for migration and future changes.
  const writeAdjusted = adjustedBefore !== undefined || Object.keys(adjusted).some(key => adjusted[key] !== next[key]);
  const pending = prepareFrozenXpGrants(player, [...additions.values()]);
  return {
    commit() {
      if (!deepEqual(player.state.get(stateKey), before) || !deepEqual(player.state.get(adjustedKey), adjustedBefore)) throw new Error('Stale issued XP totals');
      if (writeAdjusted) {
        player.state.set(adjustedKey, adjusted);
        if (!deepEqual(player.state.get(adjustedKey), adjusted)) throw new Error('Adjusted XP write rejected');
      }
      player.state.set(stateKey, next);
      if (!deepEqual(player.state.get(stateKey), next)) throw new Error('Issued XP write rejected');
      pending.commit();
    },
    rollback() {
      const failures = undoAll([
        () => pending.rollback(),
        ...(writeAdjusted ? [() => {
          if (adjustedBefore === undefined) player.state.delete(adjustedKey); else player.state.set(adjustedKey, adjustedBefore);
          if (!deepEqual(player.state.get(adjustedKey), adjustedBefore)) throw new Error('Adjusted XP rollback rejected');
        }] : []),
        () => {
          if (before === undefined) player.state.delete(stateKey); else player.state.set(stateKey, before);
          if (!deepEqual(player.state.get(stateKey), before)) throw new Error('Issued XP rollback rejected');
        },
      ]);
      if (failures.length) throw new AggregateError(failures, 'XP rollback rejected');
    },
  };
}

/** Declare the existing XP journal transition for a native atomic payment.
 * Planning reads player state but writes only a detached draft; delivery stays recoverable. */
export function planXpIncrements(player: Player, namespace: string,
  increments: readonly Omit<XpGrant, 'key' | 'cumulative' | 'baseAmount'>[]): NonNullable<PaymentPlan["state"]> {
  const draft = draftState(player.state);
  const detached = { state: draft.store } as Player;
  prepareIncrements(detached, player, namespace, increments).commit();
  return locationStateEdits(draft.finish());
}
