import type { Host, LiveLocPlacement, Player, Tile } from './index';
import { isGatheringLocation } from './gathering';
import { boundedKey } from './jsonSnapshot';

/** A placed source in one player's scene, including geometry mutation history.
 * Visibility is evaluated at capture/resolve, not counted as source replacement:
 * a transient hide restored before validation keeps the identity. A caller that
 * observes an invalid target must cancel its continuation rather than retry it.
 */
export type LocTarget = {
  locId: number;
  sourceKey?: string;
  tile: Tile;
  level: number;
  /** Captured walking plane when native bridge projection differs from the source.
   * Omitted for ordinary and legacy targets, whose actor plane equals level. */
  actorLevel?: number;
  worldViewId: number;
  identity: string;
};
export function isLocTarget(value: unknown): value is LocTarget {
  if (!isGatheringLocation(value)) return false;
  const target = value as LocTarget;
  return Number.isSafeInteger(target.locId) && target.locId > 0 && target.locId <= 2147483647 &&
    (target.sourceKey === undefined || validSourceKey(target.sourceKey)) &&
    (target.actorLevel === undefined || (Number.isSafeInteger(target.actorLevel) && target.actorLevel >= -2147483648 && target.actorLevel <= 2147483647)) &&
    typeof target.identity === 'string' && /^[0-9a-f]{64}$/.test(target.identity);
}
function validSourceKey(value: unknown): value is string {
  return boundedKey(value);
}
function placement(host: Host, player: Player, tile: Tile, level: number, id: number, key?: string) {
  return key === undefined ? host.locs.livePlacement(player, tile, level, id) : host.locs.livePlacement(player, tile, level, id, key);
}
/** Observe a visible source without granting reach. Suitable for binding a
 * pending approach; callers must still resolve reach before committing effects. */
export function observeLocTarget(player: Player, host: Host, locId: number, tile: Tile, level: number, sourceKey?: string): LocTarget | undefined {
  if (sourceKey !== undefined && !validSourceKey(sourceKey)) return undefined;
  const source = { ...(sourceKey === undefined ? {} : {sourceKey}), locId, tile: { ...tile }, level, ...(player.position.level === level ? {} : {actorLevel: player.position.level}), worldViewId: player.position.worldViewId };
  if (!isGatheringLocation(source) || !Number.isSafeInteger(locId) || locId <= 0 || locId > 2147483647) return undefined;
  const placed = placement(host, player, tile, level, locId, sourceKey);
  if (!placed || (sourceKey !== undefined && placed.sourceKey !== sourceKey) || placed.level !== level || placed.worldViewId !== source.worldViewId) return undefined;
  const target = { ...source, locId: placed.id, identity: placed.identity };
  return isLocTarget(target) ? target : undefined;
}
export function captureLocTarget(player: Player, host: Host, locId: number, tile: Tile, level: number, sourceKey?: string): LocTarget | undefined {
  const target=observeLocTarget(player,host,locId,tile,level,sourceKey);
  return target&&host.locs.isAdjacentToLoc(player,target.locId,tile,level)?target:undefined;
}
/** Resolve the captured visible placement in the same viewer scene, independent
 * of actor plane and reach. This is an identity check for an already authorized
 * continuation (e.g. after relocation), not permission to start an interaction.
 * Callers must separately bind actor life, travel and the accepted arrival. */
export function resolveLocInScene(target: unknown, player: Player, host: Host): LiveLocPlacement | undefined {
  if (!isLocTarget(target) || player.position.worldViewId !== target.worldViewId) return undefined;
  const placed = placement(host, player, target.tile, target.level, target.locId, target.sourceKey);
  return placed && (target.sourceKey === undefined || placed.sourceKey === target.sourceKey) && placed.id === target.locId && placed.level === target.level && placed.worldViewId === target.worldViewId &&
    placed.identity === target.identity ? placed : undefined;
}
export function resolveLocTarget(target: unknown, player: Player, host: Host): LiveLocPlacement | undefined {
  if (!isLocTarget(target) || player.position.level !== (target.actorLevel ?? target.level)) return undefined;
  const placed = resolveLocInScene(target, player, host);
  return placed && host.locs.isAdjacentToLoc(player, placed.id, target.tile, target.level) ? placed : undefined;
}

/** A source-bound continuation can deliberately change the source's visible
 * transform. The caller must check the allowed resolvedId before/after its edit.
 * The original appearance identity is retained for auditing, not revalidated. */
export type LocSourceTarget = LocTarget & { sourceIdentity: string };
export function isLocSourceTarget(value: unknown): value is LocSourceTarget {
  return isLocTarget(value) && typeof (value as LocSourceTarget).sourceIdentity === 'string' &&
    /^[0-9a-f]{64}$/.test((value as LocSourceTarget).sourceIdentity);
}
/** Observe a physical source without granting interaction reach. A controller
 * or intermediary must establish its own authority before committing effects. */
export function observeLocSource(player: Player, host: Host, locId: number, tile: Tile, level: number, sourceKey?: string): LocSourceTarget | undefined {
  const target = observeLocTarget(player, host, locId, tile, level, sourceKey);
  if (!target) return;
  const placed = placement(host, player, tile, level, target.locId, sourceKey);
  const result = placed && placed.identity === target.identity ? { ...target, sourceIdentity: placed.sourceIdentity } : undefined;
  return isLocSourceTarget(result) ? result : undefined;
}
export function captureLocSource(player: Player, host: Host, locId: number, tile: Tile, level: number, sourceKey?: string): LocSourceTarget | undefined {
  const target=observeLocSource(player,host,locId,tile,level,sourceKey);
  return target&&host.locs.isAdjacentToLoc(player,target.locId,tile,level)?target:undefined;
}
/** Resolve a source in the viewer's scene across deliberate appearance changes.
 * Actor plane and reach remain the caller's separate authorization policy. */
export function resolveLocSourceInScene(target: unknown, player: Player, host: Host): LiveLocPlacement | undefined {
  if (!isLocSourceTarget(target) || player.position.worldViewId !== target.worldViewId) return;
  const placed = placement(host, player, target.tile, target.level, target.locId, target.sourceKey);
  return placed && (target.sourceKey === undefined || placed.sourceKey === target.sourceKey) && placed.id === target.locId && placed.level === target.level && placed.worldViewId === target.worldViewId &&
    placed.sourceIdentity === target.sourceIdentity ? placed : undefined;
}
export function resolveLocSource(target: unknown, player: Player, host: Host): LiveLocPlacement | undefined {
  if(!isLocSourceTarget(target)||player.position.level!==(target.actorLevel??target.level))return;
  const placed=resolveLocSourceInScene(target,player,host);
  return placed&&host.locs.isAdjacentToLoc(player,placed.id,target.tile,target.level)?placed:undefined;
}
