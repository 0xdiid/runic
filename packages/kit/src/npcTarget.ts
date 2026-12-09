import type { Host, Npc, Player } from './index';

/** Serializable identity for an interaction with a moving NPC. Position may
 * change within the captured plane/world; identity and current reach may not. */
export type NpcTarget = {
  npcId: number;
  npcTypeId: number;
  npcGeneration: number;
  level: number;
  worldViewId: number;
};
export function captureNpcTarget(npc: Npc): NpcTarget {
  return { npcId: npc.id, npcTypeId: npc.typeId, npcGeneration: npc.interactionGeneration,
    level: npc.position.level, worldViewId: npc.position.worldViewId };
}
export function isNpcTarget(value: unknown): value is NpcTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const target = value as NpcTarget;
  return Number.isSafeInteger(target.npcId) && target.npcId > 0 && target.npcId <= 2147483647
    && Number.isSafeInteger(target.npcTypeId) && target.npcTypeId >= 0 && target.npcTypeId <= 2147483647
    && Number.isSafeInteger(target.npcGeneration) && target.npcGeneration >= 0
    && Number.isSafeInteger(target.level) && target.level >= 0 && target.level <= 2147483647
    && Number.isSafeInteger(target.worldViewId) && target.worldViewId >= -1 && target.worldViewId <= 2147483647;
}
/** Resolve the same living, visible NPC in the original scope using native reach.
 * No tile snapshot: moving actors remain valid while they can still be reached.
 * Range defaults to adjacency; explicit integer ranges 2–32 recheck footprint
 * and projectile LOS through the native interaction route in the player scene. */
export function resolveNpcTarget(target: unknown, player: Player, host: Host, range = 1): Npc | undefined {
  if (!Number.isSafeInteger(range) || range < 1 || range > 32 || !isNpcTarget(target)) return undefined;
  const npc = host.npcs.get(target.npcId);
  if (!npc || npc.id !== target.npcId || npc.typeId !== target.npcTypeId
    || npc.interactionGeneration !== target.npcGeneration || npc.combat.isDying
    || npc.position.level !== target.level || npc.position.worldViewId !== target.worldViewId
    || player.position.level !== target.level || player.position.worldViewId !== target.worldViewId
    || !host.npcs.isVisibleTo(npc, player)
    || !(range === 1 ? host.locs.isAdjacentToNpc(player, npc) : host.locs.isWithinNpcRange(player, npc, range))) return undefined;
  return npc;
}

/** World-controller retirement at an exact anchor, independent of player reach.
 * Callers must establish their activity authority; this verifies actor life,
 * captured scene/plane and exact current tile, not an interaction permission. */
export function resolveNpcAt(target: unknown, host: Host, at: {x:number;y:number}): Npc | undefined {
  if (!isNpcTarget(target) || !at || ![at.x,at.y].every(n=>Number.isSafeInteger(n)&&n>=-2147483648&&n<=2147483647)) return;
  const npc=host.npcs.get(target.npcId);
  return npc && npc.id===target.npcId && npc.typeId===target.npcTypeId && npc.interactionGeneration===target.npcGeneration && !npc.combat.isDying &&
    npc.position.worldViewId===target.worldViewId && npc.position.level===target.level && npc.position.x===at.x && npc.position.y===at.y ? npc : undefined;
}
