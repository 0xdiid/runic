import { state } from "../state";
import type { NpcInfoPayload } from "../types";
import type { PlayerSyncFrame } from "../../../game/sync/PlayerSyncTypes";
import type { ProjectileLaunch } from "../../../common/projectiles/ProjectileLaunch";
import type {
    RebuildNormalPayload,
    RebuildRegionPayload,
    RebuildWorldEntityPayload,
    WorldEntityInfoPayload,
} from "../types/sync";

export function subscribeRebuildRegion(fn: (payload: RebuildRegionPayload) => void): () => void {
    state.rebuildRegionListeners.add(fn);
    return () => state.rebuildRegionListeners.delete(fn);
}

export function subscribeRebuildNormal(fn: (payload: RebuildNormalPayload) => void): () => void {
    state.rebuildNormalListeners.add(fn);
    return () => state.rebuildNormalListeners.delete(fn);
}

export function subscribeRebuildWorldEntity(
    fn: (payload: RebuildWorldEntityPayload) => void,
): () => void {
    state.rebuildWorldEntityListeners.add(fn);
    return () => state.rebuildWorldEntityListeners.delete(fn);
}

export function subscribeWorldEntityInfo(fn: (payload: WorldEntityInfoPayload) => void): () => void {
    state.worldEntityInfoListeners.add(fn);
    return () => state.worldEntityInfoListeners.delete(fn);
}

export function subscribePlayerSync(cb: (frame: PlayerSyncFrame) => void): () => void {
    state.playerSyncListeners.add(cb);
    return () => state.playerSyncListeners.delete(cb);
}

export function subscribeNpcInfo(cb: (payload: NpcInfoPayload) => void): () => void {
    state.npcInfoListeners.add(cb);
    return () => state.npcInfoListeners.delete(cb);
}

export function subscribeProjectiles(cb: (spawn: ProjectileLaunch) => void): () => void {
    state.projectileListeners.add(cb);
    return () => state.projectileListeners.delete(cb);
}
