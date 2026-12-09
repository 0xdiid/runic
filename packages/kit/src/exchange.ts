/** Pure inventory/reward planning. Adapters mutate only an isolated draft. */
export interface ItemAmount<Item> { item: Item; quantity: number }
export interface ItemGrant<Item, Metadata = unknown> extends ItemAmount<Item> { metadata?: Metadata }
export interface RecipeExchange<Item, Metadata = unknown> {
  take?: readonly ItemAmount<Item>[];
  give?: readonly ItemGrant<Item, Metadata>[];
}
export type ExchangeFailure = 'invalid-quantity' | 'missing-items' | 'capacity';
export type Plan<State> = { ok: true; value: State } | { ok: false; reason: ExchangeFailure };
export interface InventoryPolicy<State, Item, Metadata = unknown> {
  copy(state: State): State;
  take(draft: State, item: Item, quantity: number): boolean;
  give(draft: State, item: Item, quantity: number, metadata?: Metadata): boolean;
}

/** Requirements are removed before rewards are placed, so hand-ins free capacity.
 * Repeated item IDs accumulate naturally. Any rejection discards the entire draft.
 */
export function planExchange<State, Item, Metadata = unknown>(
  policy: InventoryPolicy<State, Item, Metadata>, state: State,
  take: readonly ItemAmount<Item>[], give: readonly ItemGrant<Item, Metadata>[],
): Plan<State> {
  if ([...take, ...give].some(entry => !Number.isSafeInteger(entry.quantity) || entry.quantity < 1))
    return { ok: false, reason: 'invalid-quantity' };
  const draft = policy.copy(state);
  for (const entry of take)
    if (!policy.take(draft, entry.item, entry.quantity)) return { ok: false, reason: 'missing-items' };
  for (const entry of give)
    if (!policy.give(draft, entry.item, entry.quantity, entry.metadata)) return { ok: false, reason: 'capacity' };
  return { ok: true, value: draft };
}

export interface DeliveryGrant<Item, Metadata = unknown> extends ItemGrant<Item, Metadata> {
  /** Keep what fits and return the rest for a separately committed destination. */
  overflow?: boolean;
}
/** Allocate rewards in declaration order without mutating the source. Policies
 * must accept every smaller positive grant whenever they accept a larger one.
 * Binary search bounds work even for large stack quantities. Required rewards
 * reject the whole plan; overflow rewards reserve available capacity first. */
export function planDelivery<State, Item, Metadata = unknown>(
  policy: InventoryPolicy<State, Item, Metadata>, state: State,
  grants: readonly DeliveryGrant<Item, Metadata>[],
): Plan<{ inventory: State; overflow: ItemGrant<Item, Metadata>[] }> {
  if (grants.some(g => !Number.isSafeInteger(g.quantity) || g.quantity < 1))
    return { ok: false, reason: 'invalid-quantity' };
  let inventory = policy.copy(state);
  const overflow: ItemGrant<Item, Metadata>[] = [];
  for (const grant of grants) {
    const full = planExchange(policy, inventory, [], [grant]);
    if (full.ok) { inventory = full.value; continue; }
    if (!grant.overflow) return full;
    let low = 0, high = grant.quantity - 1;
    while (low < high) {
      const amount = low + Math.ceil((high - low) / 2);
      if (planExchange(policy, inventory, [], [{ ...grant, quantity: amount }]).ok) low = amount;
      else high = amount - 1;
    }
    if (low > 0) {
      const partial = planExchange(policy, inventory, [], [{ ...grant, quantity: low }]);
      if (!partial.ok) return partial;
      inventory = partial.value;
    }
    overflow.push({ item: grant.item, quantity: grant.quantity - low,
      ...(grant.metadata === undefined ? {} : { metadata: grant.metadata }) });
  }
  return { ok: true, value: { inventory, overflow } };
}

/** A count-based bag. Its capacity policy is a maximum count per item. */
export function countInventory(maxCount = Number.MAX_SAFE_INTEGER): InventoryPolicy<Record<string, number>, string> {
  if (!Number.isSafeInteger(maxCount) || maxCount < 1) throw new Error('Invalid inventory count limit.');
  return {
    copy: state => ({ ...state }),
    take: (draft, item, quantity) => {
      const have = draft[item] ?? 0;
      if (!Number.isSafeInteger(have) || have < quantity) return false;
      if (have === quantity) delete draft[item]; else draft[item] = have - quantity;
      return true;
    },
    give: (draft, item, quantity, metadata) => {
      if (metadata !== undefined) return false; // Count bags cannot retain item-instance data.
      const have = draft[item] ?? 0;
      if (!Number.isSafeInteger(have) || have < 0 || quantity > maxCount - have) return false;
      draft[item] = have + quantity;
      return true;
    },
  };
}

export interface InventorySlot<Item, Metadata = unknown> {
  item: Item | null;
  quantity: number;
  metadata?: Metadata;
}

/** Fixed slots, stackable plain items, and singleton items with instance metadata.
 * Metadata is opaque and immutable by default. Supply copyMetadata for mutable
 * instance objects; each granted singleton and each draft gets its own copy. */
export function slotInventory<Item, Metadata>(
  stackable: (item: Item) => boolean, maxStack: number,
  copyMetadata: (metadata: Metadata) => Metadata = metadata => metadata,
): InventoryPolicy<InventorySlot<Item, Metadata>[], Item, Metadata> {
  if (!Number.isSafeInteger(maxStack) || maxStack < 1) throw new Error('Invalid stack limit.');
  return {
    copy: slots => slots.map(slot => ({ ...slot, ...(slot.metadata === undefined ? {} : { metadata: copyMetadata(slot.metadata) }) })),
    take: (slots, item, quantity) => {
      let remaining = quantity;
      for (const slot of slots) {
        if (slot.item !== item || slot.quantity <= 0) continue;
        const used = Math.min(remaining, slot.quantity);
        slot.quantity -= used;
        remaining -= used;
        if (slot.quantity === 0) { slot.item = null; delete slot.metadata; }
        if (remaining === 0) return true;
      }
      return false;
    },
    give: (slots, item, quantity, metadata) => {
      const stack = metadata === undefined && stackable(item);
      if (stack) {
        const existing = slots.find(slot => slot.item === item && slot.metadata === undefined);
        if (existing) {
          if (quantity > maxStack - existing.quantity) return false;
          existing.quantity += quantity;
          return true;
        }
        if (quantity > maxStack) return false;
      }
      let remaining = quantity;
      for (const slot of slots) {
        if (slot.item !== null) continue;
        slot.item = item;
        slot.quantity = stack ? remaining : 1;
        if (metadata === undefined) delete slot.metadata;
        else slot.metadata = copyMetadata(metadata);
        remaining -= slot.quantity;
        if (remaining === 0) return true;
      }
      return false;
    },
  };
}

export interface QuestReward<Item, Skill, Metadata = unknown> {
  questPoints?: number;
  items?: readonly ItemGrant<Item, Metadata>[];
  xp?: readonly { skill: Skill; amount: number }[];
}
export type CompletionPlan<State, Skill> = {
  ok: true; inventory: State; questPoints: number; xp: readonly { skill: Skill; amount: number }[];
} | { ok: false; reason: ExchangeFailure | 'already-completed' | 'invalid-reward' };

/** Plan rewards once; storage adapters commit this result with quest completion. */
export function planQuestCompletion<State, Item, Skill, Metadata = unknown>(
  policy: InventoryPolicy<State, Item, Metadata>, inventory: State,
  progress: { completed: boolean; questPoints: number }, reward: QuestReward<Item, Skill, Metadata>,
  requirements: readonly ItemAmount<Item>[] = [],
): CompletionPlan<State, Skill> {
  if (progress.completed) return { ok: false, reason: 'already-completed' };
  const points = reward.questPoints ?? 0;
  const total = progress.questPoints + points;
  if (!Number.isSafeInteger(points) || points < 0 || !Number.isSafeInteger(total) || total < 0
    || (reward.xp ?? []).some(xp => !Number.isFinite(xp.amount) || xp.amount < 0))
    return { ok: false, reason: 'invalid-reward' };
  const exchange = planExchange(policy, inventory, requirements, reward.items ?? []);
  return exchange.ok
    ? { ok: true, inventory: exchange.value, questPoints: total, xp: reward.xp ?? [] }
    : exchange;
}
