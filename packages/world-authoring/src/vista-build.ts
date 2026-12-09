// The vista in the build (ADR 0016): the pack's rules loaded from disk, library objects as the generator sees
// them, and the map files of every square of an exterior room's 3 x 3 block. vista.ts stays pure (the editor
// runs it); this file is the node side.

import { floorTypes } from "./floors.ts";
import { hasPack, loadPack } from "./styles.ts";
import { floorIds } from "./bundle.ts";
import { Shape } from "./loc.ts";
import { tileKey, type LocPlacement, type Terrain, type Tile } from "./mapfile.ts";
import type { Library, Room } from "./room.ts";
import { BLOCK, generateVista, type Vista, type VistaObject, type VistaRules } from "./vista.ts";

/** Vista scenery is drawn as non-interactive copies of library objects: loc `FIRST_VISTA_LOC_ID + index`. */
export const FIRST_VISTA_LOC_ID = 63000;
/** Render flag on every vista tile: the client's blocked floor (its own collision agrees nothing there is walkable). */
const BLOCKED_FLOOR = 0x1;

export const DEFAULT_VISTA_PACK = "adventure";

export function loadVistaRules(pack: string = DEFAULT_VISTA_PACK): VistaRules | undefined {
    return hasPack(pack) ? loadPack(pack).vista : undefined;
}

export function vistaObject(lib: Library, key: string): VistaObject | undefined {
    const o = lib.get(key);
    return o && { sizeX: o.sizeX, sizeY: o.sizeY, shapes: o.shapes };
}

const memo = new Map<string, Vista>();

/** The room's vista (memoised on everything it reads). Throws when the rules are missing. */
export function roomVista(room: Room, lib: Library): Vista {
    const key = JSON.stringify([room.size, room.region?.originX, room.region?.originY, room.floor.default, room.floor.tiles, room.heights, room.exits.map((e) => [e.x, e.y, e.facing]), room.outdoor?.ground, room.vista, lib.objects.length]);
    const hit = memo.get(key);
    if (hit) return hit;
    const rules = loadVistaRules(room.vista?.pack);
    if (!rules) throw new Error(`${room.slug}: style pack "${room.vista?.pack ?? DEFAULT_VISTA_PACK}" has no vista rules`);
    const v = generateVista(room, rules, (k) => vistaObject(lib, k), floorTypes());
    if (memo.size > 16) memo.clear();
    memo.set(key, v);
    return v;
}

export function vistaTerrainTile(t: { under: string; over?: string; height: number }, ids: Record<string, number>): Tile {
    const out: Tile = { underlay: ids[t.under], renderFlags: BLOCKED_FLOOR };
    if (t.over) {
        out.overlay = ids[t.over];
        out.overlayShape = 0;
    }
    if (t.height) out.height = t.height;
    return out;
}

/**
 * The terrain tiles and locs of one square of the block, square offset (sdx, sdy) in -1..1 (0,0 = the room's own;
 * there only the tiles outside the room are returned). Level 0.
 */
export function vistaSquare(room: Room, lib: Library, sdx: number, sdy: number, level = 0): { tiles: Terrain; locs: LocPlacement[] } {
    const v = roomVista(room, lib);
    const ids = floorIds();
    const tiles: Terrain = new Map();
    const bx0 = (sdx + 1) * 64;
    const by0 = (sdy + 1) * 64;
    for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) {
        const t = v.tiles[(bx0 + x) * BLOCK + by0 + y];
        if (t) tiles.set(tileKey(level, x, y), vistaTerrainTile(t, ids));
    }
    const locs: LocPlacement[] = [];
    for (const l of v.locs) {
        const x = l.x - bx0;
        const y = l.y - by0;
        if (x < 0 || y < 0 || x > 63 || y > 63) continue;
        const idx = lib.indexOf(l.object);
        if (idx < 0) continue;
        locs.push({ id: FIRST_VISTA_LOC_ID + idx, level, x, y, shape: l.shape === Shape.WALL ? Shape.WALL : Shape.NORMAL, rotation: l.rot });
    }
    return { tiles, locs };
}
