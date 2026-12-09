import type { Host, Npc } from './index';
import { boundedKey } from './jsonSnapshot';
import { deepEqual } from './runtime';
import { lostReply } from './transaction';

type Receipt = { id: number; generation: number; typeId: number; owner: number | null; world: number };
const integer = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
const valid = (r: Partial<Receipt>): r is Receipt => integer(r.id) && r.id >= 0 && integer(r.generation) && r.generation >= 0
  && integer(r.typeId) && (r.owner === null || (integer(r.owner) && r.owner > 0)) && integer(r.world);
const identity = (npc: Npc): Receipt => ({ id: npc.id, generation: npc.interactionGeneration, typeId: npc.typeId,
  owner: npc.ownerPlayerId ?? null, world: npc.position.worldViewId });

/** World-persisted disposal receipts. Callers select actors they own; this helper
 * never discovers or acquires ownership. Flush from a world lifecycle worker so
 * retries can outlive a disconnected player and a fresh content epoch. */
export function npcDisposalQueue(host: Host, name: string) {
  if (!boundedKey(name)) throw Error('Invalid NPC disposal queue name');
  const key = `runic.npcDisposal.${name}`;
  const read = (): Receipt[] => {
    const value = host.world.state.get(key);
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(r => !r || typeof r !== 'object' || !valid(r as Partial<Receipt>)))
      throw Error('Invalid NPC disposal receipts');
    return JSON.parse(JSON.stringify(value)) as Receipt[];
  };
  const write = (receipts: Receipt[]) => {
    lostReply(() => host.world.state.set(key, receipts));
    if (!deepEqual(host.world.state.get(key), receipts)) throw Error('NPC disposal receipts not confirmed');
  };
  const matches = (npc: Npc | undefined, receipt: Receipt) => !!npc && deepEqual(identity(npc), receipt);
  const capture = (npcs: readonly Npc[], shared: boolean) => {
    const receipts = read();
    for (const npc of npcs) {
      const receipt = identity(npc);
      if (!valid(receipt) || (receipt.owner === null) !== shared)
        throw Error(shared ? 'Invalid shared NPC disposal identity' : 'Invalid owned NPC disposal identity');
      if (!receipts.some(r => deepEqual(r, receipt))) receipts.push(receipt);
    }
    write(receipts);
  };
  return {
    /** Persist authority before attempting removal. Failure to register refuses
     * disposal; the caller remains responsible for the actor. */
    enqueue(npcs: readonly Npc[]) {
      capture(npcs, false);
    },
    /** Explicitly capture shared actors this controller created and still owns.
     * Shared visibility does not establish controller authority: the caller must
     * validate its own spawn/ownership record before handing off these handles. */
    enqueueShared(npcs: readonly Npc[]) {
      capture(npcs, true);
    },
    /** An adopting controller may cancel only this exact current identity. The
     * cancellation must be confirmed before reusing an actor without changing it. */
    cancel(npc: Npc) {
      const receipt = identity(npc);
      if (!valid(receipt)) throw Error('Invalid owned NPC disposal identity');
      write(read().filter(r => !deepEqual(r, receipt)));
    },
    /** Attempt every receipt independently. Missing or superseded actors retire
     * their receipt without a removal. Lost replies are checked against identity. */
    flush(options: {preserveDeaths?:boolean} = {}) {
      const receipts = read();
      if (!receipts.length) return 0;
      const pending: Receipt[] = [];
      for (const receipt of receipts) {
        try {
          const current=host.npcs.get(receipt.id);
          if (!matches(current, receipt)) continue;
          // Native death processing owns pending loot and final despawn. Retire
          // the disposal receipt rather than cancelling that earned outcome.
          if(options.preserveDeaths && (current!.combat.isDying || current!.hp.current()<=0)) continue;
          lostReply(() => host.npcs.remove(receipt.id));
          if (matches(host.npcs.get(receipt.id), receipt)) pending.push(receipt);
        } catch { pending.push(receipt); }
      }
      // Preserve receipts published reentrantly, and honor cancellation while
      // a removal was attempted. Never restore a superseded disposal request.
      const remaining = read().filter(r => !receipts.some(old => deepEqual(old, r)) || pending.some(p => deepEqual(p, r)));
      write(remaining);
      return remaining.length;
    },
  };
}
