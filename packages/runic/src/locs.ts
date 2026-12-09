import type { Host, Player, Json, LocationEdit } from "@runic/kit";
import { deepEqual } from "@runic/kit/runtime";
import type { Tile } from "./host";

export interface TemporaryLocChange {
  /** Independent addition within the world/plane and visible owner scope. */
  sourceKey?: string;
  /** The loc shown; 0 removes `replaces` for the scope. */
  id: number;
  at: Tile;
  /** The loc being replaced (0 for an empty tile). With its shape, the engine's key for the change. */
  replaces?: number;
  shape?: number;
  rotation?: number;
  oldShape?: number;
  oldRotation?: number;
  /** Ticks until the engine reverts it. */
  lifetime?: number;
  /** Owner-scoped: only this player sees it, and it goes when they log out. */
  owner?: Player;
  /** Defaults to the owner's world view, else the overworld. */
  worldView?: number;
}

/**
 * Swap a loc through the engine's temporary-loc store; returns the revert. For one-shot swaps
 * inside handlers (a chest opened for 5 ticks); render-driven swaps use `<loc at replaces>`.
 */
export function temporaryLoc(
  services: Host,
  change: TemporaryLocChange,
): () => boolean {
  const { owner, at } = change;
  const worldViewId = change.worldView ?? owner?.position.worldViewId ?? -1;
  const scope = owner
    ? { worldViewId, ownerPlayerId: owner.id }
    : { worldViewId };
  const oldId = change.replaces ?? 0;
  const tile = { x: at.x, y: at.y };
  const options = defined({
    sourceKey: change.sourceKey,
    oldShape: change.oldShape,
    oldRotation: change.oldRotation,
    newShape: change.shape,
    newRotation: change.rotation,
    lifetimeTicks: change.lifetime,
  });
  const receipt = change.id === 0
    ? services.locs.removeTemporary(scope, oldId, tile, at.level, options)
    : services.locs.replaceTemporary(
      scope,
      oldId,
      change.id,
      tile,
      at.level,
      options,
    );
  if (!receipt || typeof receipt.token !== "string" || receipt.token.length === 0)
    throw new Error("Temporary location write returned no ownership token");
  return () => services.locs.clearTemporary(
    receipt.scope, receipt.oldId, receipt.tile, receipt.level, receipt.oldShape, receipt.token,
    ...(receipt.sourceKey === undefined ? [] : [receipt.sourceKey]),
  );
}

function defined<T extends object>(values: T): Partial<T> | undefined {
  const out = Object.fromEntries(
    Object.entries(values).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
  return Object.keys(out).length > 0 ? out : undefined;
}


/** Persistent shared geometry owned by one declaration within a world/plane.
 * A fresh mount advances saved ownership atomically with the geometry. Cleanup
 * only consumes its own generation; newer mounts survive late old cleanup. */
export interface NamedLocChange {
  sourceKey: string; id: number; at: Tile; shape?: number; rotation?: number; worldView?: number;
}

// Only the current local owner may reclaim a source after snapshot restoration.
// Saved generations alone cannot retire callbacks held by an older imperative mount.
const namedOwners = new WeakMap<Host, Map<string, () => void>>();

export function namedLoc(services: Host, change: NamedLocChange): () => boolean {
  const worldViewId = change.worldView ?? -1;
  const key = `runic.loc.owner:${JSON.stringify([worldViewId, change.at.level, change.sourceKey])}`;
  const tile = {x: change.at.x, y: change.at.y};
  const edit: LocationEdit = {sourceKey:change.sourceKey,oldId:0,newId:change.id,
    oldTile:tile,newTile:tile,level:change.at.level,newShape:change.shape,newRotation:change.rotation};
  let owner: {generation:number;active:boolean};
  let live = true;
  let removing = false;
  const claim = () => {
    const before = services.world.state.get(key);
    const record = before as {generation?: unknown; active?: unknown} | undefined;
    if (before !== undefined && (!record || typeof record !== 'object'
        || !Number.isSafeInteger(record.generation) || Number(record.generation) < 1
        || typeof record.active !== 'boolean')) throw new Error('Invalid saved location ownership');
    const generation = Number(record?.generation ?? 0) + 1;
    if (!Number.isSafeInteger(generation)) throw new Error('Location ownership exhausted');
    const next = {generation, active: true};
    services.locs.commitChanges({worldViewId,changes:[edit],state:[{
      key, expected:before === undefined ? {kind:'missing'} : {kind:'value',value:before},
      next:{kind:'value',value:next},
    }]});
    owner = next;
  };
  claim();
  // Epoch boot loads code before restoring state. Reclaim only after restoration,
  // before player callbacks can use or unmount this shared declaration.
  const reattach = services.events.on('world:reattach', () => { if (live && !removing) claim(); });
  const owners = namedOwners.get(services) ?? new Map<string, () => void>();
  namedOwners.set(services, owners);
  const retire = () => {
    live = false;
    reattach.unsubscribe();
    if (owners.get(key) === retire) owners.delete(key);
  };
  // A refused replacement must leave the previous owner usable, so retire it
  // only after the new geometry and saved ownership have committed.
  owners.get(key)?.();
  owners.set(key, retire);
  return () => {
    if (!live) return false;
    removing = true;
    if (!deepEqual(services.world.state.get(key),owner)) {
      retire(); return false;
    }
    services.locs.commitChanges({worldViewId,changes:[{...edit,newId:0}],state:[{
      key,expected:{kind:'value',value:owner},next:{kind:'value',value:{generation:owner.generation,active:false} as Json},
    }]});
    retire();
    return true;
  };
}
