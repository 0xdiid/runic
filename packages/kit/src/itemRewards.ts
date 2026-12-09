import type { Host, ItemReward, ItemRewardReceipt, Json, Player } from './index';
import { deepEqual } from './runtime';
import { prepareState } from './stateTransactions';

export const ITEM_REWARD_JOURNAL = 'runic.itemRewards';
export interface DeclaredItemReward { stream: string; reward: ItemReward }
interface Pending extends DeclaredItemReward { sequence: number }
interface Journal { issued: Record<string, number>; pending: Pending[] }
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const integer = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const validStream = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9._:/-]{1,240}$/.test(value);
function validateReward(reward: ItemReward) {
  if (!reward || !['ground', 'inventory-or-ground'].includes(reward.delivery) ||
      !integer(reward.itemId, 1, 2147483647) || !integer(reward.quantity, 1, 2147483647) ||
      !integer(reward.worldViewId, -1, 2147483647) || !reward.tile ||
      !integer(reward.tile.x, -2147483648, 2147483647) || !integer(reward.tile.y, -2147483648, 2147483647) || !integer(reward.tile.level, 0, 2147483647) ||
      Object.keys(reward.tile).some(key => !['x', 'y', 'level'].includes(key)) ||
      Object.keys(reward).some(key => !['delivery', 'itemId', 'quantity', 'tile', 'worldViewId', 'state', 'privateTicks', 'durationTicks', 'creditOnPickup'].includes(key)) ||
      (reward.creditOnPickup !== undefined && typeof reward.creditOnPickup !== 'boolean') ||
      (reward.privateTicks !== undefined && !integer(reward.privateTicks, 0)) || (reward.durationTicks !== undefined && !integer(reward.durationTicks, 0)))
    throw new Error('Invalid declared item reward');
  if (reward.state !== undefined && (!reward.state || reward.quantity !== 1 || reward.state.version !== 1 || !integer(reward.state.charges, 0) ||
      (reward.state.compostType !== undefined && !integer(reward.state.compostType, 0, 255)) ||
      (reward.state.consumedCharges !== undefined && !integer(reward.state.consumedCharges, 0, 2147483647)) ||
      (reward.state.instanceId !== undefined && (typeof reward.state.instanceId !== 'string' || !/^[0-9a-f]{32}$/.test(reward.state.instanceId))) ||
      Object.keys(reward.state).some(key => !['version', 'charges', 'compostType', 'consumedCharges', 'instanceId'].includes(key)))) throw new Error('Invalid item reward metadata');
}
function read(player: Player): Journal {
  const raw = player.state.get(ITEM_REWARD_JOURNAL);
  if (raw === undefined) return { issued: {}, pending: [] };
  const journal = JSON.parse(JSON.stringify(raw)) as Journal;
  if (!journal || !journal.issued || typeof journal.issued !== 'object' || Array.isArray(journal.issued) || !Array.isArray(journal.pending) ||
      Object.keys(journal.issued).length > 1024 || journal.pending.length > 128) throw new Error('Invalid item reward journal');
  for (const [stream, value] of Object.entries(journal.issued)) if (!validStream(stream) || !integer(value, 1)) throw new Error('Invalid item reward cursor');
  const last = new Map<string, number>();
  for (const entry of journal.pending) {
    if (!entry || !validStream(entry.stream) || !integer(entry.sequence, 1) || !own(journal.issued, entry.stream) || entry.sequence > journal.issued[entry.stream] ||
        (last.has(entry.stream) && entry.sequence !== last.get(entry.stream)! + 1)) throw new Error('Invalid pending item reward');
    validateReward(entry.reward); last.set(entry.stream, entry.sequence);
  }
  for (const [stream, sequence] of last) if (sequence !== journal.issued[stream]) throw new Error('Item reward journal has a sequence gap');
  return journal;
}
/** Whether committed delivery is still awaiting acknowledgement. Game adapters
 * can suppress replacement offers without inspecting the journal's save format. */
export function hasPendingItemReward(player: Player, stream: string): boolean {
  if (!validStream(stream)) throw new Error('Invalid item reward stream');
  return read(player).pending.some(entry => entry.stream === stream);
}
/** Prepare durable intent with the action's inputs/progression. No delivery occurs
 * until the enclosing transaction commits. A full queue rejects new rewards. */
export function prepareItemRewards(player: Player, rewards: readonly DeclaredItemReward[]) {
  const expected = player.state.get(ITEM_REWARD_JOURNAL);
  const next = read(player);
  for (const entry of rewards) {
    if (!validStream(entry.stream)) throw new Error('Invalid item reward stream');
    validateReward(entry.reward);
    const previous = own(next.issued, entry.stream) ? next.issued[entry.stream] : 0;
    if (!integer(previous + 1, 1) || next.pending.length >= 128 || (!previous && Object.keys(next.issued).length >= 1024))
      throw new Error('Item reward journal capacity exceeded');
    next.issued = { ...next.issued, [entry.stream]: previous + 1 };
    next.pending.push({ stream: entry.stream, sequence: previous + 1, reward: JSON.parse(JSON.stringify(entry.reward)) });
  }
  return prepareState(player.state, { [ITEM_REWARD_JOURNAL]: next as unknown as Json }, { [ITEM_REWARD_JOURNAL]: expected });
}
function validReceipt(receipt: ItemRewardReceipt | undefined, stream: string, sequence: number) {
  return receipt?.grantKey === stream && receipt.sequence === sequence &&
    (receipt.status === 'retired' || (receipt.status === 'delivered' && (receipt.destination === 'inventory' ||
      (receipt.destination === 'ground' && integer(receipt.stackId, 1, 4294967295)))));
}
/** Undelivered committed reward quantities, with receipt reconciliation. A
 * delivered-but-unacknowledged intent is already physical and must not count
 * twice. Malformed journals/receipts reject the read rather than undercount. */
export function pendingItemRewardCounts(player: Player, host: Host): { itemId: number; quantity: number }[] {
  const counts = new Map<number, number>();
  for (const entry of read(player).pending) {
    const stream = `runic:${entry.stream}`;
    const receipt = host.rewards.getGrant(player, stream, entry.sequence);
    if (receipt != null) {
      if (!validReceipt(receipt, stream, entry.sequence)) throw new Error('Invalid item reward receipt');
      continue;
    }
    const quantity = (counts.get(entry.reward.itemId) ?? 0) + entry.reward.quantity;
    if (!Number.isSafeInteger(quantity)) throw new Error('Pending item reward count exceeds safe integer range');
    counts.set(entry.reward.itemId, quantity);
  }
  return [...counts].sort(([a], [b]) => a - b).map(([itemId, quantity]) => ({ itemId, quantity }));
}

const delivering = new WeakSet<Player>();
/** Recover committed intentions without rerolling or reevaluating the destination.
 * Failed streams stop for this pass; independent streams can still progress. */
export function deliverItemRewards(player: Player, host: Host): boolean {
  if (delivering.has(player)) return false;
  delivering.add(player);
  try {
    const pending = read(player).pending, blocked = new Set<string>();
    for (const entry of pending) {
      if (blocked.has(entry.stream)) continue;
      try {
        const stream = `runic:${entry.stream}`;
        const receipt = host.rewards.grant(player, stream, entry.reward, entry.sequence);
        if (!validReceipt(receipt, stream, entry.sequence)) throw new Error('Item reward delivery not acknowledged');
        const expected = player.state.get(ITEM_REWARD_JOURNAL), current = read(player);
        const index = current.pending.findIndex(value => value.stream === entry.stream && value.sequence === entry.sequence);
        if (index < 0 || !deepEqual(current.pending[index], entry)) throw new Error('Pending item reward changed during delivery');
        current.pending.splice(index, 1);
        const ack = prepareState(player.state, { [ITEM_REWARD_JOURNAL]: current as unknown as Json }, { [ITEM_REWARD_JOURNAL]: expected });
        try { ack.commit(); } catch (error) { ack.rollback(); throw error; }
      } catch (error) {
        blocked.add(entry.stream);
        host.log.error(`Item reward ${entry.stream}/${entry.sequence} pending: ${String(error)}`);
      }
    }
    return read(player).pending.length === 0;
  } catch (error) {
    host.log.error(`Invalid item reward journal for player ${player.id}: ${String(error)}`);
    return false;
  } finally { delivering.delete(player); }
}
