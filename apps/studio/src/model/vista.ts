// An exterior room's vista in the editor (ADR 0016): world-authoring's pure generator (vista.ts)
// over the editor's library rows and the pack rules /api/library serves, memoised on what it reads. The stage
// draws it ghosted round the playable area; the build and the game draw the same tiles and scenery.

import { generateVista, type Vista } from "../../../../packages/world-authoring/src/vista.ts";
import type { Library } from "./library.ts";
import type { Room } from "./room.ts";

export { BLOCK } from "../../../../packages/world-authoring/src/vista.ts";
export type { Vista, VistaLoc, VistaTile } from "../../../../packages/world-authoring/src/vista.ts";

let memo: { key: string; lib: Library; v: Vista } | null = null;

/** The vista of a room with one, or null (no vista, no rules, or the rules do not fit the room). */
export function vistaOf(room: Room, lib: Library): Vista | null {
    if (!room.vista || !lib.vista) return null;
    const key = JSON.stringify([room.size, room.region?.originX, room.region?.originY, room.floor.default, room.floor.tiles, room.heights, room.exits.map((e) => [e.x, e.y, e.facing]), room.outdoor?.ground, room.vista]);
    if (memo && memo.key === key && memo.lib === lib) return memo.v;
    const objects = new Map(lib.objects.map((o) => [o.key, { sizeX: o.footprint.w, sizeY: o.footprint.h, shapes: o.shapes }]));
    const floors = Object.fromEntries(lib.floors.map((f) => [f.key, { kind: f.kind, blocked: f.blocked }]));
    try {
        const v = generateVista(room, lib.vista.rules, (k) => objects.get(k), floors);
        memo = { key, lib, v };
        return v;
    } catch {
        return null;
    }
}

/** The biomes the pack offers, with names and notes, for the Room tab. */
export function biomesOf(lib: Library): Array<{ key: string; name: string; note?: string }> {
    return Object.entries(lib.vista?.rules.biomes ?? {}).map(([key, b]) => ({ key, name: b.name, note: b.note }));
}
