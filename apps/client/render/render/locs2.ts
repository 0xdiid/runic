import { getClientCycle } from "../../network/ServerConnection";
import { LocModelType } from "../../rs/config/loctype/LocModelType";
import { getMapSquareId } from "../../rs/map/MapFileIndex";
import { isDoorLocType } from "../loc/SceneLocs";
import type { WebGLOsrsRendererHost } from "./hostInterface";
import { RENDER_CONSTANTS } from "./constants";

export function onLocDel(host: WebGLOsrsRendererHost, tile: { x: number; y: number }, level: number, shape: number, rotation: number): void {

        try {
            const key = `${tile.x},${tile.y},${level},${shape}`;
            host.addedLocs.delete(key);

            // Suppress the base cache-baked loc at this tile so a deregistered
            // object (e.g. a chopped tree) actually disappears - buildScene has
            // no other way to know a cache loc was removed.
            // Reserve -2-shape for independent masks; -1 remains the generic wildcard.
            host.locOverrides.set(`${tile.x | 0},${tile.y | 0},${level | 0},${-2 - (shape | 0)}`, {
                newId: 0,
                matchType: shape as LocModelType,
            });

            const mapX = Math.floor(tile.x / 64);
            const mapY = Math.floor(tile.y / 64);
            // LOC_DEL does not carry an object id. Resolve it from the current
            // per-tile loc index so deletes can stay on the same partial path.
            const deletedLoc = host.getLocIdsAtTileAllLevels(tile.x, tile.y).find((loc) => {
                if ((loc.level | 0) !== (level | 0)) return false;
                const typeRot = loc.typeRot;
                return (
                    typeRot !== undefined &&
                    ((typeRot | 0) & 0x3f) === ((shape | 0) & 0x3f) &&
                    ((typeRot >> 6) & 0x3) === ((rotation | 0) & 0x3)
                );
            });
            const locType =
                deletedLoc && (deletedLoc.id | 0) > 0
                    ? host.osrsClient.locTypeLoader.load(deletedLoc.id | 0)
                    : undefined;
            host.scheduleLocGeometryUpdate(
                mapX,
                mapY,
                locType ? (isDoorLocType(locType) ? "door" : "loc") : "full",
            );
        } catch (err) {
            console.warn("onLocDel error", err);
        }
    
}

/** Drops server loc changes in the 8x8 zone (not the gamemode's world datasets). */
export function onZoneReset(host: WebGLOsrsRendererHost, zoneX: number, zoneY: number, level: number): void {
    const x0 = zoneX * 8;
    const y0 = zoneY * 8;
    const inZone = (x: number, y: number, l: number): boolean =>
        l === level && x >= x0 && x < x0 + 8 && y >= y0 && y < y0 + 8;
    const fromKey = (key: string): [number, number, number] => {
        const [x, y, l] = key.split(",");
        return [Number(x) | 0, Number(y) | 0, Number(l) | 0];
    };
    let dropped = false;
    const affectedMaps = new Set<string>([`${Math.floor(x0 / 64)},${Math.floor(y0 / 64)}`]);
    const affect = (x: number, y: number) => affectedMaps.add(`${Math.floor(x / 64)},${Math.floor(y / 64)}`);
    for (const [key, override] of Array.from(host.locOverrides.entries())) {
        if (host.gamemodeWorldLocOverrideKeys.has(key)) continue;
        const [x, y, plane] = fromKey(key);
        const toX = override.moveToX ?? x;
        const toY = override.moveToY ?? y;
        if (!inZone(x, y, plane) && !inZone(toX, toY, plane)) continue;
        host.locOverrides.delete(key);
        affect(x, y);
        affect(toX, toY);
        dropped = true;
    }
    for (const [key,spawn] of Array.from(host.locSpawns.entries())) {
        const [x,y,plane] = fromKey(key);
        const toX = spawn.moveToX ?? x, toY = spawn.moveToY ?? y;
        if (host.gamemodeWorldLocSpawnKeys.has(key) || (!inZone(x,y,plane) && !inZone(toX,toY,plane))) continue;
        host.locSpawns.delete(key);
        affect(x,y); affect(toX,toY);
        dropped = true;
    }
    for (const [key, loc] of Array.from(host.addedLocs.entries())) {
        if (!inZone(loc.x, loc.y, loc.level)) continue;
        host.addedLocs.delete(key);
        dropped = true;
    }
    if (!dropped) return;
    if (host.instanceActive) host.scheduleInstanceLocRebuild();
    else for (const map of affectedMaps) {
        const [x, y] = map.split(",").map(Number);
        host.scheduleLocGeometryUpdate(x, y, "full");
    }
}

export function onLocAnim(host: WebGLOsrsRendererHost, 
        locId: number,
        tile: { x: number; y: number },
        level: number,
        shape: number,
        rotation: number,
        animId: number,
        worldViewId: number = -1,
        persistent: boolean = false,
        sourceKey?: string,
        clock?: import("@runic/protocol/wire").LocAnimationClock,
    ): void {

        try {
            if ((shape | 0) < 0 || (shape | 0) > 22) return;
            const overlay = host.worldEntityOverlays.get(worldViewId);
            if (worldViewId >= 0 && !overlay && host.getControlledPlayerWorldViewId() !== worldViewId) return;
            const originalTile = tile;
            let overrides = host.locOverrides;
            const timerPrefix = overlay ? `world:${worldViewId}:` : "";
            if (overlay) {
                const width = (overlay.templateChunks[0]?.length ?? 13) * 8;
                const height = (overlay.templateChunks[0]?.[0]?.length ?? 13) * 8;
                tile = { x: tile.x - overlay.worldX + width / 2 + (overlay.regionX - 6) * 8,
                    y: tile.y - overlay.worldY + height / 2 + (overlay.regionY - 6) * 8 };
                level += overlay.basePlane;
                overrides = host.worldEntityLocAnimations.get(worldViewId) ?? new Map();
                host.worldEntityLocAnimations.set(worldViewId, overrides);
            }
            const reload = () => overlay ? host.scheduleWorldEntityLocRebuild(worldViewId)
                : host.reloadLocAnimationTile(originalTile, locId);
            // Keep named animation state out of geometry and legacy wildcard slots.
            const namedKey = sourceKey === undefined ? undefined
                : `${tile.x | 0},${tile.y | 0},${level | 0},-1@${encodeURIComponent(sourceKey)}`;
            // -100-shape is animation-only; exact IDs and -2-shape masks remain geometry.
            const animationKey = namedKey ?? `${tile.x | 0},${tile.y | 0},${level | 0},${-100 - (shape | 0)}`;
            const timerKey = timerPrefix + animationKey;
            const now = getClientCycle();
            const clocks = host.locAnimationClocks ??= new Map();
            const previousClock = clocks.get(timerKey);
            const startCycle = clock && previousClock?.requestId === clock.requestId
                ? previousClock.startCycle : now - (clock ? Math.max(0, clock.elapsedMs) / 20 : 0);
            if (clock) clocks.set(timerKey, {requestId: clock.requestId, startCycle});
            else clocks.delete(timerKey);
            host.persistentLocAnimationKeys.delete(timerKey);
            const existingTimer = host.locAnimTimers.get(timerKey);
            if (existingTimer !== undefined) {
                clearTimeout(existingTimer);
                host.locAnimTimers.delete(timerKey);
            }

            if (
                !overlay && host.interactHighlightActiveTarget?.kind === "loc" &&
                (host.interactHighlightActiveTarget.plane | 0) === (level | 0) &&
                (host.interactHighlightActiveTarget.tileX | 0) === (tile.x | 0) &&
                (host.interactHighlightActiveTarget.tileY | 0) === (tile.y | 0)
            ) {
                host.clearInteractHighlightActiveTarget();
            }
            if (
                !overlay && host.interactHighlightHoverTarget?.kind === "loc" &&
                (host.interactHighlightHoverTarget.plane | 0) === (level | 0) &&
                (host.interactHighlightHoverTarget.tileX | 0) === (tile.x | 0) &&
                (host.interactHighlightHoverTarget.tileY | 0) === (tile.y | 0)
            ) {
                host.clearInteractHighlightHoverTarget();
            }

            overrides.set(animationKey, {
                newId: locId | 0,
                newRotation: rotation & 0x3,
                seqId: animId | 0,
                seqStartCycle: startCycle,
                seqRandomStart: false,
                sourceKey,
                matchType: shape as LocModelType,
                matchRotation: rotation & 3,
            });
            reload();

            if (persistent) {
                host.persistentLocAnimationKeys.set(timerKey, animationKey);
                return;
            }
            const durationMs = Math.max(0, host.getLocAnimationDurationMs(animId) - (now - startCycle) * 20);
            const timer = setTimeout(() => {
                // A queued callback from a replaced animation cannot clear its successor.
                if (host.locAnimTimers.get(timerKey) !== timer) return;
                const current = overrides.get(animationKey);
                const changed = current?.seqId === (animId | 0);
                if (changed) overrides.delete(animationKey);
                host.locAnimTimers.delete(timerKey);
                clocks.delete(timerKey);
                if (changed) reload();
            }, durationMs);
            host.locAnimTimers.set(timerKey, timer);
        } catch (err) {
            console.warn("onLocAnim error", err);
        }
    
}

export function reloadLocAnimationTile(host: WebGLOsrsRendererHost, tile: { x: number; y: number }, locId: number): void {

        const mapX = Math.floor((tile.x | 0) / 64);
        const mapY = Math.floor((tile.y | 0) / 64);
        if (host.instanceActive) {
            host.scheduleInstanceLocRebuild();
            return;
        }
        const locType = host.osrsClient.locTypeLoader.load(locId | 0);
        host.scheduleLocGeometryUpdate(
            mapX,
            mapY,
            locType && isDoorLocType(locType) ? "door" : "loc",
        );
    
}

export function getLocAnimationDurationMs(host: WebGLOsrsRendererHost, seqId: number): number {

        const fallbackMs = 2400;
        try {
            const seqType = host.osrsClient.seqTypeLoader.load(seqId | 0) as any;
            if (!seqType) return fallbackMs;
            let cycles = 0;
            const isSkeletal =
                (typeof seqType.isSkeletalSeq === "function" && seqType.isSkeletalSeq()) ||
                (seqType.skeletalId ?? -1) >= 0;
            if (isSkeletal) {
                const duration =
                    typeof seqType.getSkeletalDuration === "function"
                        ? seqType.getSkeletalDuration()
                        : 0;
                cycles = Math.max(1, duration | 0);
            } else if (Array.isArray(seqType.frameLengths)) {
                for (const frameLength of seqType.frameLengths) {
                    cycles += Math.max(1, Number(frameLength) | 0);
                }
            }
            if (!(cycles > 0)) return fallbackMs;
            return Math.max(600, Math.min(10000, cycles * 20 + 120));
        } catch {
            return fallbackMs;
        }
    
}

export function scheduleLocReload(host: WebGLOsrsRendererHost, mapX: number, mapY: number): void {

        const id = getMapSquareId(mapX, mapY);
        host.pendingLocReloadMaps.set(id, { mapX: mapX | 0, mapY: mapY | 0 });
        if (host.pendingLocReloadFlushTimer) return;
        const flush = () => {
            host.pendingLocReloadFlushTimer = undefined;
            if (host.pendingLocReloadMaps.size === 0) return;
            const batch = Array.from(host.pendingLocReloadMaps.values());
            host.pendingLocReloadMaps.clear();
            host.beginLocReloadBatch(batch);
        };
        host.pendingLocReloadFlushTimer = setTimeout(
            flush,
            RENDER_CONSTANTS.LOC_RELOAD_FLUSH_DELAY_MS,
        );
    
}
