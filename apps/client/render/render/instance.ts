import { getMapSquareId } from "../../rs/map/MapFileIndex";
import { Scene } from "../../rs/scene/Scene";
import { SdMapData } from "../loader/SdMapData";
import { SdMapDataLoader } from "../loader/SdMapDataLoader";
import { SdMapLoaderInput } from "../loader/SdMapLoaderInput";
import type { WebGLOsrsRendererHost } from "./hostInterface";

export async function loadInstanceScene(host: WebGLOsrsRendererHost, 
        templateChunks: number[][][],
        regionX: number,
        regionY: number,
    ): Promise<void> {

        // A rebuild is a new scene: the previous one's added locs (another instance's, or the
        // world's) do not belong in it. The server replays this scene's locs after the rebuild.
        dropSceneLocs(host);
        if (!host.osrsClient.loadedCache) return;

        // Suppress normal map streaming while the instance is active
        host.instanceActive = true;
        host.instanceTemplateChunks = templateChunks;
        host.instanceRegionX = regionX;
        host.instanceRegionY = regionY;

        // regionX/Y are chunk coordinates from the REBUILD_REGION packet.
        // The player tile = regionX*8, regionY*8. Map square = tile / 64.
        const playerMapX = ((regionX * 8) / Scene.MAP_SQUARE_SIZE) | 0;
        const playerMapY = ((regionY * 8) / Scene.MAP_SQUARE_SIZE) | 0;

        console.log(
            `[WebGLOsrsRenderer] Loading instance scene at map (${playerMapX}, ${playerMapY}) from region (${regionX}, ${regionY})...`,
        );

        // Clear existing maps so the instance scene is the only one rendered
        host.mapManager.clearMaps();

        await host.doInstanceSceneBuild(templateChunks, regionX, regionY, playerMapX, playerMapY);

        // LOC_ADD_CHANGE packets arrive after REBUILD_REGION on the same socket.
        // By now they are stored in addedLocs. Schedule a deferred rebuild to
        // include them; the short delay batches any remaining in-flight packets.
        if (host.addedLocs.size > 0) {
            host.scheduleInstanceLocRebuild();
        }
    
}

export async function doInstanceSceneBuild(host: WebGLOsrsRendererHost, 
        templateChunks: number[][][],
        regionX: number,
        regionY: number,
        playerMapX: number,
        playerMapY: number,
    ): Promise<void> {

        const extraLocs = host.getInstanceExtraLocs(playerMapX, playerMapY);

        const input: SdMapLoaderInput = {
            mapX: playerMapX,
            mapY: playerMapY,
            maxLevel: Math.max(0, Math.min(Scene.MAX_LEVELS - 1, host.maxLevel | 0)),
            loadNpcs: host.loadNpcs,
            smoothTerrain: host.smoothTerrain,
            minimizeDrawCalls: !host.hasMultiDraw,
            loadedTextureIds: host.loadedTextureIds,
            instance: { templateChunks, regionX, regionY },
            locOverrides: host.locOverrides,
            terrainOverrides: host.terrainOverrides,
            extraLocs,
        };

        const mapData = await host.osrsClient.workerPool.queueLoad<
            SdMapLoaderInput,
            SdMapData | undefined,
            SdMapDataLoader
        >(host.dataLoader, input);

        if (mapData) {
            console.log(
                `[WebGLOsrsRenderer] Instance scene loaded: vertices=${
                    mapData.vertices?.length ?? 0
                } indices=${mapData.indices?.length ?? 0} mapX=${mapData.mapX} mapY=${
                    mapData.mapY
                } border=${mapData.borderSize} extraLocs=${extraLocs?.length ?? 0}`,
            );
            // Clear any in-flight normal map loads that arrived during the async instance build
            host.mapsToLoad.clear();
            host.pendingStreamMapsByGeneration.clear();
            // Bypass grid/generation checks: instance scenes are always valid
            host.mapsToLoad.push(mapData);
            // Register the map in MapManager so it isn't pruned
            host.mapManager.loadingMapIds.add(getMapSquareId(playerMapX, playerMapY));
        } else {
            console.warn("[WebGLOsrsRenderer] Instance scene load returned no data");
        }
    
}

export function getInstanceExtraLocs(host: WebGLOsrsRendererHost, 
        playerMapX: number,
        playerMapY: number,
    ): SdMapLoaderInput["extraLocs"] {

        if (host.addedLocs.size === 0) return undefined;

        // Instance scene is built as a single map square at (playerMapX, playerMapY).
        // Collect all addedLocs: the scene builder will filter by bounds.
        const locs: Array<{
            id: number;
            x: number;
            y: number;
            level: number;
            shape: number;
            rotation: number;
        }> = [];
        for (const loc of host.addedLocs.values()) {
            locs.push({
                id: loc.locId,
                x: loc.x,
                y: loc.y,
                level: loc.level,
                shape: loc.shape,
                rotation: loc.rotation,
            });
        }
        return locs.length > 0 ? locs : undefined;
    
}

export function scheduleInstanceLocRebuild(host: WebGLOsrsRendererHost, ): void {

        if (host.instanceLocRebuildTimer !== null) {
            clearTimeout(host.instanceLocRebuildTimer);
        }
        host.instanceLocRebuildTimer = setTimeout(() => {
            host.instanceLocRebuildTimer = null;
            if (!host.instanceActive || !host.instanceTemplateChunks) return;
            const playerMapX = ((host.instanceRegionX * 8) / Scene.MAP_SQUARE_SIZE) | 0;
            const playerMapY = ((host.instanceRegionY * 8) / Scene.MAP_SQUARE_SIZE) | 0;
            console.log(
                `[WebGLOsrsRenderer] Rebuilding instance scene with ${host.addedLocs.size} extra locs`,
            );
            host.doInstanceSceneBuild(
                host.instanceTemplateChunks,
                host.instanceRegionX,
                host.instanceRegionY,
                playerMapX,
                playerMapY,
            );
        }, 100);
    
}

export function clearInstance(host: WebGLOsrsRendererHost, ): void {

        dropSceneLocs(host);
        host.instanceActive = false;
        host.instanceTemplateChunks = null;
        if (host.instanceLocRebuildTimer !== null) {
            clearTimeout(host.instanceLocRebuildTimer);
            host.instanceLocRebuildTimer = null;
        }
        host.mapManager.clearMaps();
        console.log("[WebGLOsrsRenderer] Instance cleared, normal map streaming resumed");
    
}

/**
 * Forgets the added locs (LOC_ADD_CHANGE) of the scene being left, with the base-loc masks they
 * set, so they cannot render in the next one. Gamemode world overrides stay.
 */
export function dropSceneLocs(host: WebGLOsrsRendererHost): void {
    for (const loc of host.addedLocs.values()) {
        const mask = `${loc.x | 0},${loc.y | 0},${loc.level | 0},${-2 - (loc.shape | 0)}`;
        if (!host.gamemodeWorldLocOverrideKeys.has(mask)) host.locOverrides.delete(mask);
    }
    host.addedLocs.clear();
}
