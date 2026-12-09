import type { ResourceTracker, TrackedNode, Player, Tile } from '../index';
import { createFakeWorld } from './fakeHost';

export function createTrackedWorld(overrides: Parameters<typeof createFakeWorld>[0] = {}, freshWrappers = false) {
  const all = new Map<string, { nodes: Map<string, TrackedNode>; expire: (node: TrackedNode) => void; api: ResourceTracker }>();
  let draws = 0;
  let nextToken = 0;
  // This fixture models temporary visibility only; native tests cover layer composition.
  const customLocs = overrides.locs as Record<string, ((...args: any[]) => any) | undefined> | undefined;
  const overlays = new Map<string, { scope: { worldViewId: number; ownerPlayerId?: number }; oldId: number; newId: number; tile: Tile; level: number; sourceKey?: string; token: string }>();
  const write = (hide: boolean, args: any[]) => {
    const [scope, oldId] = args;
    const newId = hide ? 0 : args[2], tile = args[hide ? 2 : 3], level = args[hide ? 3 : 4];
    const options = args[hide ? 4 : 5];
    const custom = hide ? customLocs?.removeTemporary : customLocs?.replaceTemporary;
    const receipt = custom ? custom(...args) : { scope, oldId, newId, tile, level, oldShape: 10, token: `temporary:${++nextToken}` };
    if (receipt?.token) overlays.set(receipt.token, {scope,oldId,newId,tile,level,sourceKey: options?.targetSourceKey,token:receipt.token});
    return receipt;
  };
  const world = createFakeWorld({ ...overrides, locs: {
    ...overrides.locs,
    replaceTemporary: (...args: any[]) => write(false, args),
    removeTemporary: (...args: any[]) => write(true, args),
    clearTemporary: (...args: any[]) => {
      const result = customLocs?.clearTemporary?.(...args);
      if (result !== false) overlays.delete(args[5]);
      return result;
    },
    livePlacement: (player: Player, tile: Tile, level: number, id?: number, sourceKey?: string) => {
      const overlay = [...overlays.values()].reverse().find(o => o.scope.worldViewId === player.position.worldViewId
        && (o.scope.ownerPlayerId === undefined || o.scope.ownerPlayerId === player.id)
        && o.tile.x === tile.x && o.tile.y === tile.y && o.level === level && o.sourceKey === sourceKey);
      if (overlay && (overlay.newId <= 0 || overlay.newId !== id)) return null;
      return customLocs?.livePlacement?.(player, tile, level, id, sourceKey);
    },
  }, gathering: {
    tracker: (name: string) => { const api = all.get(name)?.api; return api && (freshWrappers ? { ...api } : api); },
    registerTracker: (name: string, expire: (node: TrackedNode) => void) => {
      const nodes = new Map<string, TrackedNode>();
      const clone = <T,>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value));
      const api: ResourceTracker = {
        add: (key, tile, level, expiryTick, data, options) => { nodes.set(key, clone({ key, tile, level, expiryTick, data, worldViewId: options?.worldViewId ?? -1 })); },
        addWithRandomDuration: (key, tile, level, tick, range, data, options) => {
          if (nodes.has(key)) return;
          if (range.min !== range.max) draws++;
          api.add(key, tile, level, tick + range.min, data, options);
        },
        get: key => clone(nodes.get(key)), has: key => nodes.has(key), remove: key => nodes.delete(key),
        getByTile: (tile, level, worldViewId = -1) => clone([...nodes.values()].find(n => n.tile.x === tile.x && n.tile.y === tile.y && n.level === level && n.worldViewId === worldViewId)),
        hasTile: (tile, level, worldViewId) => !!api.getByTile(tile, level, worldViewId),
        setExpiry: (key, expiryTick) => { const node = nodes.get(key); if (node) node.expiryTick = expiryTick; },
      };
      all.set(name, { nodes, expire, api }); return api;
    },
    unregisterTracker: (name: string) => { all.delete(name); },
  } });
  return { world, all, draws: () => draws, expire(tick: number) {
    for (const tracker of all.values()) for (const node of [...tracker.nodes.values()]) if (node.expiryTick <= tick) {
      tracker.nodes.delete(node.key); tracker.expire(node);
    }
  } };
}

