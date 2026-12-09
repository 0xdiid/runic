import {
    getWorldLocChanges,
    getWorldLocSpawns,
    getWorldTerrainOverrides,
} from "../../common/gamemode/GamemodeContentStore";
import { LocModelType } from "../../rs/config/loctype/LocModelType";
import { getMapSquareId } from "../../rs/map/MapFileIndex";
import { SdMapData } from "../loader/SdMapData";
import type { WebGLOsrsRendererHost } from "./hostInterface";
import { StreamMapBatch } from "./constants";

export function getPendingStreamMapCount(host: WebGLOsrsRendererHost, ): number {

        let count = 0;
        for (const batch of host.pendingStreamMapsByGeneration.values()) {
            count += batch.size;
        }
        return count | 0;
    
}

export function hasPendingMapStreamingWork(host: WebGLOsrsRendererHost, ): boolean {

        if (host.mapsToLoad.length > 0) return true;
        if (host.mapManager.loadingMapIds.size > 0) return true;
        return host.getPendingStreamMapCount() > 0;
    
}

export function syncStreamGenerationFromMapManager(host: WebGLOsrsRendererHost, ): void {

        const revision = host.mapManager.getGridRevision() | 0;
        if (revision === host.observedGridRevision) return;
        const nextExpected = new Set(host.mapManager.getGridMapIdsSnapshot());
        let carryForward: StreamMapBatch | undefined;
        for (const [generation, batch] of host.pendingStreamMapsByGeneration.entries()) {
            if ((generation | 0) >= revision) continue;
            for (const [mapId, mapData] of batch.entries()) {
                if (nextExpected.has(mapId)) {
                    if (!carryForward) carryForward = new Map<number, SdMapData>();
                    carryForward.set(mapId, mapData);
                } else {
                    host.mapManager.loadingMapIds.delete(mapId);
                }
            }
            host.pendingStreamMapsByGeneration.delete(generation);
        }
        host.observedGridRevision = revision;

        // Detect cross-region teleport: if none of the new maps are loaded,
        // skip the fog fade-in so they appear instantly.
        let hasOverlap = false;
        for (const mapId of nextExpected) {
            if (host.mapManager.mapSquares.has(mapId)) {
                hasOverlap = true;
                break;
            }
        }
        if (!hasOverlap && nextExpected.size > 0) {
            host.skipMapFadeIn = true;
        }

        host.activeStreamGeneration = revision;
        host.activeStreamExpectedMapIds = nextExpected;
        if (carryForward && carryForward.size > 0) {
            const active =
                host.pendingStreamMapsByGeneration.get(revision) ?? new Map<number, SdMapData>();
            for (const [mapId, mapData] of carryForward.entries()) {
                active.set(mapId, mapData);
            }
            host.pendingStreamMapsByGeneration.set(revision, active);
        }
    
}

export function queueStreamMapData(host: WebGLOsrsRendererHost, mapData: SdMapData, streamGeneration?: number): void {

        // Reject normal map data while an instance scene is active
        if (host.instanceActive) return;

        const mapId = getMapSquareId(mapData.mapX, mapData.mapY);
        const inTargetGrid = host.mapManager.isMapInTargetGrid(mapData.mapX, mapData.mapY);
        if (!inTargetGrid) {
            host.mapManager.loadingMapIds.delete(mapId);
            return;
        }

        const currentGeneration = host.activeStreamGeneration | 0;
        const queuedGeneration = typeof streamGeneration === "number" ? streamGeneration | 0 : 0;
        const targetGeneration =
            queuedGeneration > currentGeneration
                ? queuedGeneration
                : queuedGeneration > 0 && queuedGeneration < currentGeneration
                    ? currentGeneration
                    : Math.max(currentGeneration, queuedGeneration);

        let batch = host.pendingStreamMapsByGeneration.get(targetGeneration);
        if (!batch) {
            batch = new Map<number, SdMapData>();
            host.pendingStreamMapsByGeneration.set(targetGeneration, batch);
        }
        batch.set(mapId, mapData);
    
}

export function applyReadyStreamGenerationBatch(host: WebGLOsrsRendererHost, time: number): number {

        const generation = host.activeStreamGeneration | 0;
        const expected = host.activeStreamExpectedMapIds;
        const pending = host.pendingStreamMapsByGeneration.get(generation);
        if (!pending || expected.size === 0) return 0;
        if (
            !host.mainProgram ||
            !host.mainAlphaProgram ||
            !host.npcProgram ||
            !host.textureArray ||
            !host.textureMaterials ||
            !host.waterTextures ||
            !host.sceneUniformBuffer
        ) {
            return 0;
        }
        const mainProgram = host.mainProgram;
        const mainAlphaProgram = host.mainAlphaProgram;
        const npcProgram = host.npcProgram;
        const textureArray = host.textureArray;
        const textureMaterials = host.textureMaterials;
        const waterTextures = host.waterTextures;
        const sceneUniformBuffer = host.sceneUniformBuffer;

        // Apply maps as they arrive, but never apply surrounding chunks before
        // the player's own chunk (index 0 in the ordered grid).  This ensures the
        // map square the player is standing on always renders first.
        let applied = 0;
        let allReady = true;
        const orderedMapIds = host.mapManager.getGridMapIdsSnapshot();
        let playerChunkReady = false;
        if (orderedMapIds.length > 0) {
            const firstId = orderedMapIds[0];
            const firstMx = firstId >> 8;
            const firstMy = firstId & 0xff;
            playerChunkReady =
                !!pending.get(firstId) ||
                !!host.mapManager.getMap(firstMx, firstMy) ||
                host.mapManager.invalidMapIds.has(firstId);
        }
        for (const mapId of orderedMapIds) {
            const mapData = pending.get(mapId);
            if (!mapData) {
                const mx = mapId >> 8;
                const my = mapId & 0xff;
                if (!host.mapManager.getMap(mx, my) && !host.mapManager.invalidMapIds.has(mapId)) {
                    allReady = false;
                }
                continue;
            }
            if (!playerChunkReady) {
                allReady = false;
                continue;
            }
            if (!host.isValidMapData(mapData)) continue;
            pending.delete(mapId);
            applied++;
            host.loadMap(
                mainProgram,
                mainAlphaProgram,
                npcProgram,
                textureArray,
                textureMaterials,
                waterTextures,
                sceneUniformBuffer,
                mapData,
                time,
            );
        }
        if (allReady || pending.size === 0) {
            host.pendingStreamMapsByGeneration.delete(generation);
        }
        if (allReady) {
            host.skipMapFadeIn = false;
        }
        return applied | 0;
    
}

export function getMapIdForWorldTile(host: WebGLOsrsRendererHost, x: number, y: number): number {

        return getMapSquareId(Math.floor((x | 0) / 64), Math.floor((y | 0) / 64));
    
}

/** The gamemode's loc and terrain changes (`client_data`) into the map overrides; returns the maps they touch. */
export function applyGamemodeWorldLocs(host: WebGLOsrsRendererHost): Set<number> {
    const affected = new Set<number>();
    const overrideKeys = new Set<string>();
    const spawnKeys = new Set<string>();
    const terrainKeys = new Set<string>();
    for (const c of getWorldLocChanges()) {
        const key = `${c.x},${c.y},${c.level},${c.oldId}`;
        overrideKeys.add(key);
        affected.add(host.getMapIdForWorldTile(c.x, c.y));
        host.locOverrides.set(key, {
            newId: c.newId,
            newRotation: c.newRotation !== undefined ? c.newRotation & 0x3 : undefined,
            moveToX: c.moveToX,
            moveToY: c.moveToY,
            matchType: c.matchType as LocModelType | undefined,
            matchRotation: c.matchRotation !== undefined ? c.matchRotation & 0x3 : undefined,
        });
    }
    for (const s of getWorldLocSpawns()) {
        const key = `${s.x},${s.y},${s.level},${s.locId},${s.shape},${s.rotation & 0x3}`;
        spawnKeys.add(key);
        affected.add(host.getMapIdForWorldTile(s.x, s.y));
        host.locSpawns.set(key, { id: s.locId, type: s.shape, rotation: s.rotation & 0x3 });
    }
    for (const t of getWorldTerrainOverrides()) {
        const key = `${t.x},${t.y},${t.level}`;
        terrainKeys.add(key);
        affected.add(host.getMapIdForWorldTile(t.x, t.y));
        host.terrainOverrides.set(key, {
            underlay: t.underlay,
            overlay: t.overlay,
            shape: t.shape,
            rotation: t.rotation !== undefined ? t.rotation & 0x3 : undefined,
            renderFlags: t.renderFlags !== undefined ? t.renderFlags & 0xff : undefined,
        });
    }
    // Drop what an earlier dataset set and this one does not.
    const drop = (old: Set<string>, next: Set<string>, map: Map<string, unknown>) => {
        for (const key of old) {
            if (next.has(key)) continue;
            map.delete(key);
            const [x, y] = key.split(",");
            affected.add(host.getMapIdForWorldTile(Number(x) | 0, Number(y) | 0));
        }
    };
    drop(host.gamemodeWorldLocOverrideKeys, overrideKeys, host.locOverrides);
    drop(host.gamemodeWorldLocSpawnKeys, spawnKeys, host.locSpawns);
    drop(host.gamemodeWorldTerrainOverrideKeys, terrainKeys, host.terrainOverrides);
    host.gamemodeWorldLocOverrideKeys = overrideKeys;
    host.gamemodeWorldLocSpawnKeys = spawnKeys;
    host.gamemodeWorldTerrainOverrideKeys = terrainKeys;
    return affected;
}

/** Reloads the loaded maps a new dataset touches. */
export function refreshGamemodeWorldLocs(host: WebGLOsrsRendererHost): void {
    const affected = host.applyGamemodeWorldLocs();
    if (affected.size === 0 || !host.osrsClient.loadedCache || host.instanceActive) return;
    for (const mapId of affected) {
        if (!host.mapManager.mapSquares.has(mapId) && !host.mapManager.loadingMapIds.has(mapId)) continue;
        host.pendingLocUpdates.add(mapId);
        host.scheduleLocReload(mapId >> 8, mapId & 0xff);
    }
}
