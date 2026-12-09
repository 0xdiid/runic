import { prepareXpIncrements, deliverXpGrants, type XpGrant } from "@runic/kit/xpGrants";
import { deepEqual, sharedReads, type Host, type InventoryEntry, type ItemState, type Player } from "@runic/kit";

/**
 * The Runic store is a dispatch layer over the engine's state through the kit. State stays
 * in the engine (it serializes and encodes it for the wire); dispatch gives it one write path
 * with client sync, rollback and events.
 */

export type PlayerAction =
  | { type: "varp/set"; id: number; value: number }
  | { type: "varbit/set"; id: number; value: number }
  | { type: "inv/add"; itemId: number; quantity: number }
  | { type: "inv/take"; itemId: number; quantity: number }
  | {
      type: "inv/setSlot";
      slot: number;
      itemId: number;
      quantity: number;
      state?: ItemState;
    }
  | { type: "skill/addXp"; skillId: number; xp: number }
  | { type: "message"; text: string };

export interface DispatchResult {
  ok: boolean;
  /** Why the batch was rolled back, when it was. */
  reason?: string;
  /** Committed XP remains queued for recovery. Do not repeat the transaction. */
  pendingRewards?: boolean;
}

class Rollback extends Error {}

/**
 * Apply one action, or a batch as a transaction: inventory slots and vars written by the
 * batch are restored if any action fails or throws, one inventory snapshot is sent when
 * the batch commits, and XP, messages and events are delivered only after the commit.
 * XP is journaled with the writes and retried after host failures. Presentation
 * failures are logged without misreporting the committed batch as a rollback.
 */
export function dispatch(
  player: Player,
  services: Host,
  actions: PlayerAction | readonly PlayerAction[],
): DispatchResult {
  const batch = Array.isArray(actions)
    ? (actions as readonly PlayerAction[])
    : [actions as PlayerAction];
  const inventory = services.inventory;
  const bus = services.events;
  const before = new Map<number, InventoryEntry>();
  const attemptedSlots = new Set<number>();
  const varpsBefore = new Map<number, number>();
  const varbitsBefore = new Map<number, number>();
  const events: Array<() => void> = [];
  const postCommit: Array<() => void> = [];
  let inventoryTouched = false;
  const xp: Array<Omit<XpGrant, 'key' | 'cumulative'>> = [];
  let xpPlan: ReturnType<typeof prepareXpIncrements> | undefined;

  const entries = () => inventory.items(player);
  const snapshotBefore = () => {
    if (before.size === 0)
      for (const entry of entries()) before.set(entry.slot, { ...entry, ...(entry.state ? { state: { ...entry.state } } : {}) });
  };
  const writeSlot = (
    slot: number,
    itemId: number,
    quantity: number,
    state?: ItemState,
  ) => {
    snapshotBefore();
    attemptedSlots.add(slot);
    inventoryTouched = true;
    inventory.setSlot(player, slot, itemId, quantity, state);
    const actual = entries().find((entry) => entry.slot === slot);
    if (
      (actual?.itemId ?? -1) !== itemId ||
      (actual?.quantity ?? 0) !== quantity || !deepEqual(actual?.state, state)
    ) {
      throw new Rollback(`inventory write to slot ${slot} did not apply`);
    }
  };

  try {
    for (const action of batch) {
      switch (action.type) {
        case "varp/set": {
          const previous = player.vars.getVarp(action.id);
          if (!varpsBefore.has(action.id)) varpsBefore.set(action.id, previous);
          player.vars.setVarp(action.id, action.value);
          if (player.vars.getVarp(action.id) !== action.value) throw new Rollback(`varp ${action.id} did not apply`);
          services.vars.sendVarp(player, action.id, action.value);
          if (previous !== action.value) {
            events.push(() =>
              bus.emit("varp:changed", {
                player,
                varpId: action.id,
                value: action.value,
                previous,
              }),
            );
          }
          break;
        }
        case "varbit/set": {
          const previous = player.vars.getVarbit(action.id);
          if (!varbitsBefore.has(action.id))
            varbitsBefore.set(action.id, previous);
          player.vars.setVarbit(action.id, action.value);
          if (player.vars.getVarbit(action.id) !== action.value) throw new Rollback(`varbit ${action.id} did not apply`);
          services.vars.sendVarbit(player, action.id, action.value);
          break;
        }
        case "inv/add": {
          if (!Number.isSafeInteger(action.quantity) || action.quantity < 1) throw new Rollback("invalid item quantity");
          snapshotBefore();
          inventoryTouched = true;
          const result = inventory.add(
            player,
            action.itemId,
            action.quantity,
          );
          for (const entry of entries())
            if (
              !before.has(entry.slot) ||
              before.get(entry.slot)!.itemId !== entry.itemId
            )
              attemptedSlots.add(entry.slot);
          if (result.added !== action.quantity)
            throw new Rollback(
              `could not add ${action.quantity} x ${action.itemId}`,
            );
          events.push(() =>
            bus.emit("item:obtain", {
              player,
              itemId: action.itemId,
              quantity: action.quantity,
            }),
          );
          break;
        }
        case "inv/take": {
          if (!Number.isSafeInteger(action.quantity) || action.quantity < 1) throw new Rollback("invalid item quantity");
          let remaining = action.quantity;
          for (const entry of entries()) {
            if (
              entry.itemId !== action.itemId ||
              entry.quantity <= 0 ||
              remaining <= 0
            )
              continue;
            const amount = Math.min(remaining, entry.quantity);
            const left = entry.quantity - amount;
            writeSlot(
              entry.slot,
              left > 0 ? action.itemId : -1,
              left,
              left > 0 ? entry.state : undefined,
            );
            remaining -= amount;
          }
          if (remaining > 0)
            throw new Rollback(`missing ${remaining} x ${action.itemId}`);
          break;
        }
        case "inv/setSlot":
          writeSlot(action.slot, action.itemId, action.quantity, action.state);
          break;
        case "skill/addXp":
          if (!Number.isSafeInteger(action.skillId) || action.skillId < 0 || !Number.isFinite(action.xp) || action.xp < 0)
            throw new Rollback("invalid XP reward");
          services.skills.get(player, action.skillId);
          xp.push({ skill: action.skillId, amount: action.xp, source: "skill" });
          break;
        case "message":
          postCommit.push(() => services.messages.game(player, action.text));
          break;
      }
    }
    if (xp.length) {
      xpPlan = prepareXpIncrements(player, "runic.dispatch", xp);
      xpPlan.commit();
    }
  } catch (error) {
    xpPlan?.rollback();
    // add() may partially mutate an existing stack or throw before returning.
    // Detect every changed slot, not only newly occupied slots it reported.
    if (inventoryTouched) {
      for (const entry of entries())
        if (!deepEqual(entry, before.get(entry.slot))) attemptedSlots.add(entry.slot);
    }
    for (const slot of attemptedSlots) {
      const previous = before.get(slot);
      inventory.setSlot(
        player,
        slot,
        previous?.itemId ?? -1,
        previous?.quantity ?? 0,
        previous?.state,
      );
    }
    for (const [id, value] of varpsBefore) {
      player.vars.setVarp(id, value);
      services.vars.sendVarp(player, id, value);
    }
    for (const [id, value] of varbitsBefore) {
      player.vars.setVarbit(id, value);
      services.vars.sendVarbit(player, id, value);
    }
    if (inventoryTouched) inventory.sync(player);
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  const present = (effect: () => void) => {
    try { effect(); }
    catch (error) { services.log.error?.(`[runic] Committed dispatch effect failed: ${String(error)}`); }
  };
  if (inventoryTouched) present(() => inventory.sync(player));
  const delivered = deliverXpGrants(player, services);
  for (const effect of postCommit) present(effect);
  for (const emit of events) present(emit);
  return delivered ? { ok: true } : { ok: true, pendingRewards: true };
}

/** Subscription side of a player's scope: tells React when to re-read the engine state. */
export class PlayerStore {
  private readonly listeners = new Set<() => void>();
  constructor(readonly player: Player) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Selectors only read, so the same read (the inventory, a quest varp) costs one host call per pass. */
  notify(): void {
    sharedReads(() => {
      for (const listener of [...this.listeners]) listener();
    });
  }
}
