import { LocModelType } from "../../rs/config/loctype/LocModelType";
import { getMapSquareId } from "../../rs/map/MapFileIndex";
import { isDoorLocType } from "../loc/SceneLocs";
import type { WebGLOsrsRendererHost } from "./hostInterface";

export function onLocChange(host: WebGLOsrsRendererHost, 
        oldId: number,
        newId: number,
        tile: { x: number; y: number },
        level: number,
        opts?: {
            oldTile?: { x: number; y: number };
            newTile?: { x: number; y: number };
            oldRotation?: number;
            newRotation?: number;
            newShape?: number;
            sourceKey?: string;
        },
    ): void {

        try {
            console.log(
                `[WebGLRenderer] Loc change: ${oldId} -> ${newId} at (${tile.x}, ${tile.y}, ${level})`,
            );

            const oldTile = opts?.oldTile ?? tile;
            const newTile = opts?.newTile;
            const oldLocType =
                (oldId | 0) > 0 ? host.osrsClient.locTypeLoader.load(oldId | 0) : undefined;
            const newLocType =
                (newId | 0) > 0 ? host.osrsClient.locTypeLoader.load(newId | 0) : undefined;
            const hasUnknownLocType =
                ((oldId | 0) > 0 && oldLocType === undefined) ||
                ((newId | 0) > 0 && newLocType === undefined);
            const oldIsDoor = oldLocType !== undefined && isDoorLocType(oldLocType);
            const newIsDoor = newLocType !== undefined && isDoorLocType(newLocType);
            // Keeping doors and ordinary locs in separate GPU groups lets us
            // match the game's partial loc-update behaviour. A change that
            // crosses those groups retains the conservative full rebuild.
            const isDoorOnlyUpdate =
                !hasUnknownLocType &&
                (oldId <= 0 || oldIsDoor) &&
                (newId <= 0 || newIsDoor) &&
                (oldIsDoor || newIsDoor);
            const isLocOnlyUpdate = !hasUnknownLocType && !oldIsDoor && !newIsDoor;
            const matchesChangedTile = (target: {
                tileX: number;
                tileY: number;
                plane: number;
            }): boolean => {
                if ((target.plane | 0) !== (level | 0)) return false;
                if (
                    (target.tileX | 0) === (oldTile.x | 0) &&
                    (target.tileY | 0) === (oldTile.y | 0)
                ) {
                    return true;
                }
                if (
                    newTile &&
                    (target.tileX | 0) === (newTile.x | 0) &&
                    (target.tileY | 0) === (newTile.y | 0)
                ) {
                    return true;
                }
                return false;
            };

            if (
                host.interactHighlightActiveTarget?.kind === "loc" &&
                matchesChangedTile(host.interactHighlightActiveTarget)
            ) {
                host.clearInteractHighlightActiveTarget();
            }
            if (
                host.interactHighlightHoverTarget?.kind === "loc" &&
                matchesChangedTile(host.interactHighlightHoverTarget)
            ) {
                host.clearInteractHighlightHoverTarget();
            }
            const overrideRotation =
                typeof opts?.newRotation === "number" ? opts.newRotation & 0x3 : undefined;

            const namedSpawn = opts?.sourceKey !== undefined;
            const legacyKey = `${oldTile.x | 0},${oldTile.y | 0},${level | 0}`;
            const candidates = [...host.locSpawns.entries()].filter(([key, spawn]) => {
                const [x,y,plane] = key.split(",").map(Number);
                return namedSpawn ? spawn.sourceKey === opts!.sourceKey && plane === level :
                    spawn.sourceKey === undefined && spawn.id === oldId && plane === level &&
                    (spawn.moveToX ?? x) === oldTile.x && (spawn.moveToY ?? y) === oldTile.y;
            });
            // A named root never falls back to ID/shape matching. Legacy updates
            // still require a unique current-ID source; explicit zero creates the
            // legacy tile slot without consuming a coincident replacement.
            if ((namedSpawn || oldId > 0) && candidates.length > 1) return;
            const selected = candidates.length === 1 && (namedSpawn || oldId > 0) ? candidates[0] : undefined;
            const spawnKey = selected?.[0] ?? (namedSpawn ? `${legacyKey},spawn:${encodeURIComponent(opts!.sourceKey!)}` : legacyKey);
            const existingSpawn = selected?.[1] ?? host.locSpawns.get(spawnKey);
            const isSpawnedLoc = namedSpawn || oldId === 0 || selected !== undefined;

            // A change owns its exact source root. Other roots and shape masks
            // at either endpoint belong to independent projected layers; zone
            // resets retire obsolete state before the canonical replay.

            const addedCandidates = [...host.addedLocs.entries()].filter(([, loc]) =>
                loc.locId === oldId && loc.x === oldTile.x && loc.y === oldTile.y && loc.level === level);
            let authoredTile = oldTile;
            if (!namedSpawn && addedCandidates.length === 1 && oldId > 0) {
                // Exact changes can target a temporary/shared added layer. Update
                // that final geometry while retaining the source's base mask.
                const [key, previous] = addedCandidates[0];
                host.addedLocs.delete(key);
                if (newId > 0) {
                    const at = newTile ?? oldTile;
                    const shape = opts?.newShape ?? previous.shape;
                    host.addedLocs.set(`${at.x},${at.y},${level},${shape}`, {
                        locId: newId | 0, x: at.x, y: at.y, level, shape,
                        rotation: overrideRotation ?? previous.rotation,
                    });
                    host.locOverrides.set(`${at.x},${at.y},${level},${-2 - shape}`, {
                        newId: 0, matchType: shape as LocModelType,
                    });
                }
                if (host.instanceActive) host.scheduleInstanceLocRebuild();
            } else if (isSpawnedLoc) {
                const [rootX,rootY] = spawnKey.split(",").map(Number);
                authoredTile = {x:rootX,y:rootY};
                // Retain the authored anchor for endpoint reset and move replay.
                if (host.instanceActive) host.scheduleInstanceLocRebuild();
                if ((newId | 0) === 0) {
                    host.locSpawns.delete(spawnKey);
                } else {
                    // Use the shape from the server (matches loc_add_change_v2 OSRS packet),
                    // or inherit from the existing spawn, or default to NORMAL (10).
                    const spawnType =
                        typeof opts?.newShape === "number"
                            ? (opts.newShape as LocModelType)
                            : (existingSpawn?.type ?? LocModelType.NORMAL);
                    host.locSpawns.set(spawnKey, {
                        id: newId | 0,
                        type: spawnType,
                        rotation: overrideRotation ?? existingSpawn?.rotation ?? 0,
                        sourceKey: opts?.sourceKey ?? existingSpawn?.sourceKey,
                        moveToX: newTile?.x ?? existingSpawn?.moveToX,
                        moveToY: newTile?.y ?? existingSpawn?.moveToY,
                    });
                }
            } else {
                // Compose a change targeting the current replacement back onto
                // its authored root, including roots moved from another tile.
                let overrideKey = `${oldTile.x},${oldTile.y},${level},${oldId}`;
                if (!host.locOverrides.has(overrideKey)) {
                    const candidates = [...host.locOverrides.entries()].filter(([key, value]) => {
                        const [x, y, plane, root] = key.split(",").map(Number);
                        return root > 0 && plane === level && value.newId === oldId &&
                            (value.moveToX ?? x) === oldTile.x && (value.moveToY ?? y) === oldTile.y;
                    });
                    // Ambiguous roots require an explicit source identity; never
                    // choose one based on map iteration order.
                    if (candidates.length === 1) overrideKey = candidates[0][0];
                }
                const previous = host.locOverrides.get(overrideKey);
                const [rootX, rootY] = overrideKey.split(",").map(Number);
                authoredTile = {x: rootX, y: rootY};
                const destination = newTile ?? oldTile;
                const moved = destination.x !== rootX || destination.y !== rootY;
                host.locOverrides.set(overrideKey, {
                    newId: newId | 0,
                    newRotation: overrideRotation ?? previous?.newRotation,
                    moveToX: moved ? destination.x | 0 : undefined,
                    moveToY: moved ? destination.y | 0 : undefined,
                    matchType: previous?.matchType,
                    matchRotation: previous?.matchRotation,
                });
            }

            // Moving locs can cross map-square boundaries (e.g., edge gates).
            // Reload both affected map squares so moved geometry can appear on the new side.
            const oldMapX = Math.floor(oldTile.x / 64);
            const oldMapY = Math.floor(oldTile.y / 64);
            const newMapX = Math.floor((newTile?.x ?? oldTile.x) / 64);
            const newMapY = Math.floor((newTile?.y ?? oldTile.y) / 64);
            const mapKeys = new Set<string>([
                `${oldMapX}:${oldMapY}`, `${newMapX}:${newMapY}`,
                `${Math.floor(authoredTile.x / 64)}:${Math.floor(authoredTile.y / 64)}`,
                ...(existingSpawn ? [`${Math.floor((existingSpawn.moveToX ?? authoredTile.x) / 64)}:${Math.floor((existingSpawn.moveToY ?? authoredTile.y) / 64)}`] : []),
            ]);

            for (const mapKey of mapKeys) {
                const [mxRaw, myRaw] = mapKey.split(":");
                const mx = Number(mxRaw) | 0;
                const my = Number(myRaw) | 0;
                const mapId = getMapSquareId(mx, my);
                if (
                    isDoorOnlyUpdate &&
                    !host.pendingLocUpdates.has(mapId) &&
                    !host.pendingLocGeometryUpdates.has(mapId)
                ) {
                    host.pendingDoorLocUpdates.add(mapId);
                } else if (
                    isLocOnlyUpdate &&
                    !host.pendingLocUpdates.has(mapId) &&
                    !host.pendingDoorLocUpdates.has(mapId)
                ) {
                    host.pendingLocGeometryUpdates.add(mapId);
                } else {
                    host.pendingLocUpdates.add(mapId);
                    host.pendingLocGeometryUpdates.delete(mapId);
                    host.pendingDoorLocUpdates.delete(mapId);
                }
                host.scheduleLocReload(mx, my);
            }

            const mapSummary = [...mapKeys]
                .map((entry) => {
                    const [mxRaw, myRaw] = entry.split(":");
                    return `(${Number(mxRaw) | 0}, ${Number(myRaw) | 0})`;
                })
                .join(", ");
            console.log(`Refreshing map square(s) ${mapSummary} via loc geometry refresh`);
        } catch (err) {
            console.warn("onLocChange error", err);
        }
    
}

export function getExtraLocsForMap(host: WebGLOsrsRendererHost, 
        mapX: number,
        mapY: number,
    ):
        | Array<{
        id: number;
        x: number;
        y: number;
        level: number;
        shape: number;
        rotation: number;
    }>
        | undefined {

        if (host.addedLocs.size === 0) return undefined;
        const minX = mapX * 64;
        const minY = mapY * 64;
        const maxX = minX + 64;
        const maxY = minY + 64;
        const locs: Array<{
            id: number;
            x: number;
            y: number;
            level: number;
            shape: number;
            rotation: number;
        }> = [];
        for (const loc of host.addedLocs.values()) {
            if (loc.x >= minX && loc.x < maxX && loc.y >= minY && loc.y < maxY) {
                locs.push({
                    id: loc.locId,
                    x: loc.x,
                    y: loc.y,
                    level: loc.level,
                    shape: loc.shape,
                    rotation: loc.rotation,
                });
            }
        }
        return locs.length > 0 ? locs : undefined;
    
}

export function scheduleLocGeometryUpdate(host: WebGLOsrsRendererHost, 
        mapX: number,
        mapY: number,
        group: "loc" | "door" | "full",
    ): void {

        const mapId = getMapSquareId(mapX, mapY);
        if (
            group === "door" &&
            !host.pendingLocUpdates.has(mapId) &&
            !host.pendingLocGeometryUpdates.has(mapId)
        ) {
            host.pendingDoorLocUpdates.add(mapId);
        } else if (
            group === "loc" &&
            !host.pendingLocUpdates.has(mapId) &&
            !host.pendingDoorLocUpdates.has(mapId)
        ) {
            host.pendingLocGeometryUpdates.add(mapId);
        } else {
            host.pendingLocUpdates.add(mapId);
            host.pendingLocGeometryUpdates.delete(mapId);
            host.pendingDoorLocUpdates.delete(mapId);
        }
        host.scheduleLocReload(mapX, mapY);
    
}

export function onLocAddChange(host: WebGLOsrsRendererHost, 
        locId: number,
        tile: { x: number; y: number },
        level: number,
        shape: number,
        rotation: number,
    ): void {

        try {
            const key = `${tile.x},${tile.y},${level},${shape}`;
            host.addedLocs.set(key, { locId, x: tile.x, y: tile.y, level, shape, rotation });

            // Suppress the base cache-baked loc at this tile so it doesn't
            // keep rendering alongside (or instead of) the new one - buildScene
            // has no other way to know a cache loc was replaced/removed.
            // Reserve -2-shape for independent masks; -1 remains the generic wildcard.
            host.locOverrides.set(`${tile.x | 0},${tile.y | 0},${level | 0},${-2 - (shape | 0)}`, {
                newId: 0,
                matchType: shape as LocModelType,
            });

            const mapX = Math.floor(tile.x / 64);
            const mapY = Math.floor(tile.y / 64);
            if (host.instanceActive) {
                // In instance mode, schedule a deferred instance scene rebuild
                // that includes the new loc via extraLocs.
                host.scheduleInstanceLocRebuild();
            } else {
                const locType = host.osrsClient.locTypeLoader.load(locId | 0);
                host.scheduleLocGeometryUpdate(
                    mapX,
                    mapY,
                    locType && isDoorLocType(locType) ? "door" : "loc",
                );
            }
            console.log(
                `[WebGLRenderer] Loc add: ${locId} at (${tile.x}, ${tile.y}, ${level}) shape=${shape} -> map (${mapX}, ${mapY})`,
            );
        } catch (err) {
            console.warn("onLocAddChange error", err);
        }
    
}
