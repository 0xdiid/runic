import { composeWorldEntityTransform } from "../../game/worldview/WorldEntityTransform";

import { getMapSquareId } from "../../rs/map/MapFileIndex";
import { Scene } from "../../rs/scene/Scene";
import { WebGLMapSquare } from "../WebGLMapSquare";
import { WorldEntityAnimator } from "../WorldEntityAnimator";
import { SdMapData } from "../loader/SdMapData";
import { SdMapDataLoader } from "../loader/SdMapDataLoader";
import { SdMapLoaderInput } from "../loader/SdMapLoaderInput";
import type { WebGLOsrsRendererHost } from "./hostInterface";
import { RENDER_CONSTANTS } from "./constants";

export async function loadWorldEntityScene(host: WebGLOsrsRendererHost, 
        entityIndex: number,
        templateChunks: number[][][],
        regionX: number,
        regionY: number,
        worldX: number,
        worldY: number,
        sizeX: number,
        sizeZ: number,
        extraLocs: Array<{
        sourceKey?: string;
            id: number;
            x: number;
            y: number;
            level: number;
            shape: number;
            rotation: number;
        }>,
        configId: number = -1,
        extraNpcs?: Array<{ id: number; x: number; y: number; level: number }>,
        basePlane: number = 0,
        resetAnimations: boolean = false,
        templateLocChanges: import("@runic/protocol/wire").WorldLocChange[] = [],
    ): Promise<void> {

        if (resetAnimations) clearWorldEntityLocAnimations(host, entityIndex);
        if (!host.osrsClient.loadedCache) return;

        const previousEntity = host.osrsClient.worldViewManager.getWorldEntity(entityIndex);
        const preserveEntity = previousEntity !== undefined && previousEntity.configId === configId;
        const loadToken = host.nextWorldEntityLoadToken++;
        host.worldEntityLoadTokens.set(entityIndex, loadToken);
        if (host.worldEntityOverlays.has(entityIndex)) {
            const retryAfter = host.worldEntityReloadAfterMs.get(entityIndex);
            clearWorldEntity(host, entityIndex, preserveEntity);
            // A recovery load must not erase its own retry cooldown.
            if (retryAfter !== undefined) host.worldEntityReloadAfterMs.set(entityIndex, retryAfter);
            host.worldEntityLoadTokens.set(entityIndex, loadToken);
        }

        const sceneTilesX = (templateChunks[0]?.length ?? 13) * 8;
        const sceneTilesY = (templateChunks[0]?.[0]?.length ?? 13) * 8;
        const sceneSizeHalf = sceneTilesX / 2;
        const entityWorldBaseX = worldX - sceneSizeHalf;
        const entityWorldBaseY = worldY - sceneTilesY / 2;

        // Use a unique mapX/Y for the overlay that won't collide with real map squares
        const overlayMapX = 200 + entityIndex;
        const overlayMapY = 200 + entityIndex;
        const overlayMapId = getMapSquareId(overlayMapX, overlayMapY);
        // Reserve overlay ownership before the worker runs. Primary-world grid
        // pruning must not cancel this load and trigger a duplicate recovery request.
        host.mapManager.worldEntityMapIds.add(overlayMapId);
        host.mapManager.loadingMapIds.add(overlayMapId);

        console.log(
            `[WebGLOsrsRenderer] Loading world entity overlay: entity=${entityIndex} config=${configId} source=(${regionX},${regionY}) worldPos=(${worldX},${worldY}) renderBase=(${entityWorldBaseX},${entityWorldBaseY})`,
        );

        host.worldEntityOverlays.set(entityIndex, {
            entityIndex,
            configId,
            templateChunks,
            regionX,
            regionY,
            worldX,
            worldY,
            sizeX,
            sizeZ,
            extraLocs,
            extraNpcs,
            basePlane,
            templateLocChanges,
        });

        host.osrsClient.worldViewManager.createWorldView(entityIndex, sceneTilesX, sceneTilesY, {
            baseX: Math.floor(entityWorldBaseX),
            baseY: Math.floor(entityWorldBaseY),
            configId,
            templateChunks,
            regionX,
            regionY,
            worldX,
            worldY,
            sizeXEntity: sizeX,
            sizeZEntity: sizeZ,
            extraLocs,
            extraNpcs,
        }, preserveEntity);

        if (configId >= 0 && !preserveEntity) {
            host.ensureWorldEntityAnimator();
            host.worldEntityAnimator?.addEntity(entityIndex, configId, host.lastTick);
        }

        // Authored entity locs use the deck's anchored frame and relative plane.
        // The worker builds in source-scene coordinates before applying renderPos.
        const sceneBaseX = (regionX - 6) * 8;
        const sceneBaseY = (regionY - 6) * 8;
        const allExtraLocs = extraLocs.map(loc => ({
            ...loc,
            x: loc.x - entityWorldBaseX + sceneBaseX,
            y: loc.y - entityWorldBaseY + sceneBaseY,
            level: loc.level + basePlane,
        }));
        console.log(
            `[WebGLOsrsRenderer] World entity overlay: ${allExtraLocs.length} extra locs, ${
                extraNpcs?.length ?? 0
            } extra NPCs`,
        );

        // Template edits are an authoritative snapshot in deck coordinates. Merge
        // into a fresh map so neither animations nor the main scene inherit them.
        const animationOverrides = host.worldEntityLocAnimations?.get(entityIndex);
        let locOverrides = animationOverrides;
        const locSpawns: NonNullable<SdMapLoaderInput["locSpawns"]> = new Map();
        if (templateLocChanges.length > 0) {
            locOverrides = new Map(animationOverrides);
            for (const change of templateLocChanges) {
                const x = change.x - entityWorldBaseX + sceneBaseX;
                const y = change.y - entityWorldBaseY + sceneBaseY;
                const plane = change.level + basePlane;
                if (change.oldId === 0 && change.newId > 0) {
                    // The server has already composed these shape layers. Inject
                    // before bridge projection without reapplying cache-root edits.
                    locSpawns.set(`${x},${y},${plane},${locSpawns.size}`, {
                        id: change.newId, type: change.matchType ?? 10,
                        rotation: change.newRotation ?? 0, finalGeometry: true,
                        sourceKey: change.sourceKey,
                    });
                    continue;
                }
                // Match the worker's independent shape-mask slots at this anchor.
                const slot = change.oldId === -1 && change.newId === 0 && change.matchType !== undefined
                    ? -2 - change.matchType : change.oldId;
                const key = `${x},${y},${plane},${slot}`;
                locOverrides.set(key, {
                    ...locOverrides.get(key),
                    newId: change.newId,
                    newRotation: change.newRotation,
                    moveToX: change.moveToX === undefined ? undefined
                        : change.moveToX - entityWorldBaseX + sceneBaseX,
                    moveToY: change.moveToY === undefined ? undefined
                        : change.moveToY - entityWorldBaseY + sceneBaseY,
                    matchType: change.matchType,
                    matchRotation: change.matchRotation,
                });
            }
        }
        const input: SdMapLoaderInput = {
            mapX: overlayMapX,
            mapY: overlayMapY,
            maxLevel: Math.max(0, Math.min(Scene.MAX_LEVELS - 1, host.maxLevel | 0)),
            loadNpcs: host.loadNpcs,
            smoothTerrain: host.smoothTerrain,
            minimizeDrawCalls: !host.hasMultiDraw,
            loadedTextureIds: host.loadedTextureIds,
            instance: { templateChunks, regionX, regionY },
            locOverrides,
            locSpawns: locSpawns.size > 0 ? locSpawns : undefined,
            overrideRenderPos: { x: entityWorldBaseX, y: entityWorldBaseY },
            extraLocs: allExtraLocs.length > 0 ? allExtraLocs : undefined,
            extraNpcs: extraNpcs && extraNpcs.length > 0 ? extraNpcs : undefined,
        };

        let mapData: SdMapData | undefined;
        try {
            mapData = await host.osrsClient.workerPool.queueLoad<
                SdMapLoaderInput,
                SdMapData | undefined,
                SdMapDataLoader
            >(host.dataLoader, input);
        } catch (error) {
            // Superseded requests must not release a newer request's marker.
            if (host.worldEntityLoadTokens.get(entityIndex) !== loadToken) return;
            host.mapManager.loadingMapIds.delete(overlayMapId);
            console.warn(`[WebGLOsrsRenderer] World entity overlay load failed: entity=${entityIndex}`, error);
            return;
        }

        if (host.worldEntityLoadTokens.get(entityIndex) !== loadToken) {
            return;
        }

        if (mapData) {
            console.log(
                `[WebGLOsrsRenderer] World entity overlay loaded: entity=${entityIndex} vertices=${
                    mapData.vertices?.length ?? 0
                }`,
            );
            host.mapsToLoad.push(mapData);
            host.mapManager.loadingMapIds.add(overlayMapId);
            host.mapManager.worldEntityMapIds.add(overlayMapId);
        } else {
            host.mapManager.loadingMapIds.delete(overlayMapId);
        }
    
}

export function ensureWorldEntityOverlaysLoaded(host: WebGLOsrsRendererHost, nowMs: number): void {

        for (const [entityIndex, overlay] of host.worldEntityOverlays) {
            const overlayMapX = 200 + entityIndex;
            const overlayMapY = 200 + entityIndex;
            const overlayMapId = getMapSquareId(overlayMapX, overlayMapY);
            if (host.mapManager.mapSquares.has(overlayMapId)) continue;
            if (host.mapManager.loadingMapIds.has(overlayMapId)) continue;

            const retryAfter = host.worldEntityReloadAfterMs.get(entityIndex) ?? 0;
            if (nowMs < retryAfter) continue;

            host.worldEntityReloadAfterMs.set(entityIndex, nowMs + 250);
            console.warn(
                `[WebGLOsrsRenderer] Missing world entity overlay map, reloading entity=${entityIndex}`,
            );
            void host.loadWorldEntityScene(
                overlay.entityIndex,
                overlay.templateChunks,
                overlay.regionX,
                overlay.regionY,
                overlay.worldX,
                overlay.worldY,
                overlay.sizeX,
                overlay.sizeZ,
                overlay.extraLocs,
                overlay.configId,
                overlay.extraNpcs,
                overlay.basePlane,
                false,
                overlay.templateLocChanges,
            );
        }
    
}

export function scheduleWorldEntityLocRebuild(host: WebGLOsrsRendererHost, entityIndex: number): void {
    host.pendingWorldEntityLocRebuilds.add(entityIndex);
    if (host.worldEntityLocRebuildTimer !== null) return;
    host.worldEntityLocRebuildTimer = setTimeout(() => {
        host.worldEntityLocRebuildTimer = null;
        const pending = [...host.pendingWorldEntityLocRebuilds];
        host.pendingWorldEntityLocRebuilds.clear();
        for (const id of pending) {
            const overlay = host.worldEntityOverlays.get(id);
            if (!overlay) continue;
            host.loadWorldEntityScene(
                overlay.entityIndex,
                overlay.templateChunks,
                overlay.regionX,
                overlay.regionY,
                overlay.worldX,
                overlay.worldY,
                overlay.sizeX,
                overlay.sizeZ,
                overlay.extraLocs,
                overlay.configId,
                overlay.extraNpcs,
                overlay.basePlane,
                false,
                overlay.templateLocChanges,
            );
        }
    }, 150);
}

export function ensureWorldEntityAnimator(host: WebGLOsrsRendererHost, ): void {

        if (host.worldEntityAnimator) return;
        host.worldEntityAnimator = new WorldEntityAnimator(
            host.osrsClient.worldEntityTypeLoader,
            host.osrsClient.seqTypeLoader,
            host.osrsClient.skeletalSeqLoader,
        );
    
}

export function getWorldEntityIndexForMapId(host: WebGLOsrsRendererHost, mapId: number): number | undefined {

        for (const [entityIndex] of host.worldEntityOverlays) {
            const overlayMapX = 200 + entityIndex;
            const overlayMapY = 200 + entityIndex;
            if (getMapSquareId(overlayMapX, overlayMapY) === mapId) {
                return entityIndex;
            }
        }
        return undefined;
    
}

export function getOverlayMapForEntity(host: WebGLOsrsRendererHost, entityIndex: number): WebGLMapSquare | undefined {

        const overlayMapId = getMapSquareId(200 + entityIndex, 200 + entityIndex);
        return host.mapManager.mapSquares.get(overlayMapId);
    
}

export function getWorldEntityTransform(host: WebGLOsrsRendererHost, entityIndex: number): Float32Array {
    const animation = host.worldEntityAnimator?.getTransform(entityIndex) ?? WebGLMapSquare.IDENTITY_MAT4;
    const entity = host.osrsClient.worldViewManager.getWorldEntity(entityIndex);
    const view = host.osrsClient.worldViewManager.getWorldView(entityIndex);
    if (!entity?.hasReceivedPosition || !view) return animation;
    const pos = entity.position;
    if (pos.x === view.worldX * 128 && pos.z === view.worldY * 128 &&
        pos.y === 0 && pos.orientation === 0) return animation;
    return composeWorldEntityTransform(view.worldX, view.worldY, pos, host.osrsClient.camera.viewMatrix, animation);
}

export function getWorldEntityTransformForMap(host: WebGLOsrsRendererHost, map: WebGLMapSquare): Float32Array {

        if (!host.mapManager.worldEntityMapIds.has(map.id)) {
            return WebGLMapSquare.IDENTITY_MAT4;
        }
        const entityIndex = host.getWorldEntityIndexForMapId(map.id);
        if (entityIndex === undefined) return WebGLMapSquare.IDENTITY_MAT4;
        return host.getWorldEntityTransform(entityIndex) ?? WebGLMapSquare.IDENTITY_MAT4;
    
}

export function getWorldEntityTransformForMapOrOverlap(host: WebGLOsrsRendererHost, map: WebGLMapSquare): Float32Array {

        const direct = host.getWorldEntityTransformForMap(map);
        if (direct !== WebGLMapSquare.IDENTITY_MAT4) return direct;
        for (const [entityIndex, overlay] of host.worldEntityOverlays) {
            const entityMapX = Math.floor(overlay.worldX / 64) | 0;
            const entityMapY = Math.floor(overlay.worldY / 64) | 0;
            if (map.mapX === entityMapX && map.mapY === entityMapY) {
                return (
                    host.getWorldEntityTransform(entityIndex) ??
                    WebGLMapSquare.IDENTITY_MAT4
                );
            }
        }
        return WebGLMapSquare.IDENTITY_MAT4;
    
}

export function getWorldEntityDeckHeight(host: WebGLOsrsRendererHost, _overworldTileX: number, _overworldTileY: number): number {

        for (const [, overlay] of host.worldEntityOverlays) {
            if (overlay.deckHeight !== undefined && overlay.deckHeight !== 0) {
                return overlay.deckHeight;
            }
        }
        return 0;
    
}

export function getNpcModelYOffset(host: WebGLOsrsRendererHost, deckHeight: number = 0): number {

        // npc.vert.glsl subtracts this uniform. Invert the shared clearance so
        // NPCs use the same effective world-space offset as players.
        return -(deckHeight + RENDER_CONSTANTS.ACTOR_GROUND_CLEARANCE_MODEL_UNITS);
    
}

export function getWorldEntityTransformForTile(host: WebGLOsrsRendererHost, tileX: number, tileY: number): Float32Array {

        for (const [entityIndex, overlay] of host.worldEntityOverlays) {
            const halfSize = (overlay.sizeX * 8) / 2;
            const minX = overlay.worldX - halfSize;
            const maxX = overlay.worldX + halfSize;
            const minY = overlay.worldY - halfSize;
            const maxY = overlay.worldY + halfSize;
            if (tileX >= minX && tileX < maxX && tileY >= minY && tileY < maxY) {
                return (
                    host.getWorldEntityTransform(entityIndex) ??
                    WebGLMapSquare.IDENTITY_MAT4
                );
            }
        }
        return WebGLMapSquare.IDENTITY_MAT4;
    
}

// A server scene snapshot replaces animation ownership. Internal renderer reloads
// retain it; surviving server requests replay immediately after the snapshot.
export function clearWorldEntityLocAnimations(host: WebGLOsrsRendererHost, entityIndex: number): void {
    host.worldEntityLocAnimations?.delete(entityIndex);
    for (const key of host.locAnimationClocks?.keys() ?? []) {
        if (key.startsWith(`world:${entityIndex}:`)) host.locAnimationClocks.delete(key);
    }
    for (const key of host.persistentLocAnimationKeys?.keys() ?? []) {
        if (key.startsWith(`world:${entityIndex}:`)) host.persistentLocAnimationKeys.delete(key);
    }
    for (const [key, timer] of host.locAnimTimers ?? []) {
        if (key.startsWith(`world:${entityIndex}:`)) {
            clearTimeout(timer);
            host.locAnimTimers.delete(key);
        }
    }
}

export function clearWorldEntity(host: WebGLOsrsRendererHost, entityIndex: number, preserveEntity = false): void {
        host.pendingWorldEntityLocRebuilds.delete(entityIndex);

        const overlayMapX = 200 + entityIndex;
        const overlayMapY = 200 + entityIndex;
        const overlayMapId = getMapSquareId(overlayMapX, overlayMapY);
        host.mapManager.worldEntityMapIds.delete(overlayMapId);
        host.mapManager.loadingMapIds.delete(overlayMapId);
        host.mapManager.removeMap(overlayMapX, overlayMapY);
        host.worldEntityOverlays.delete(entityIndex);
        host.worldEntityLoadTokens.delete(entityIndex);
        host.worldEntityReloadAfterMs.delete(entityIndex);
        if (!preserveEntity) {
            clearWorldEntityLocAnimations(host, entityIndex);
            host.worldEntityAnimator?.removeEntity(entityIndex);
            host.osrsClient.worldViewManager.removeWorldView(entityIndex);
        }
    
}
