// The facts the content rules need about a room's geometry (content/check.ts RoomFacts), from a room file and
// the library through the same code the room rules and the host data use: placements with their ids, the tiles
// no one stands on (non-walkable footprints, blocked floors), and each object's menu.

import { isBlockedFloor } from "../floors.ts";
import { coversFootprint, floorAt, footprintTiles, isWallShape, resolvePlacements, walkableOf, type Library, type Room } from "../room.ts";
import type { RoomFacts } from "./check.ts";

export function roomFacts(room: Room, lib: Library): RoomFacts {
    const blocked = new Set<string>();
    for (let x = 0; x < room.size.w; x++) for (let y = 0; y < room.size.h; y++) if (isBlockedFloor(floorAt(room, x, y))) blocked.add(`${x},${y}`);
    const resolved = resolvePlacements(room, lib);
    for (const p of resolved) {
        if (!p.lib || walkableOf(p)) continue;
        if (coversFootprint(p.shape)) for (const t of footprintTiles({ ...p, lib: p.lib })) blocked.add(`${t.x},${t.y}`);
    }
    return {
        slug: room.slug,
        size: { ...room.size },
        placements: room.placements.map((p, index) => ({ index, ...(p.id !== undefined ? { id: p.id } : {}), object: p.object, x: p.x, y: p.y, wall: isWallShape(resolved[index].shape) })),
        blocked,
        actions: libraryActions(lib),
    };
}

/** A library lookup: an object's `actions` ([] when it has none), undefined when there is no such object. */
export const libraryActions = (lib: Library) => (key: string): string[] | undefined => {
    const o = lib.get(key);
    return o ? [...(o.actions ?? [])] : undefined;
};
