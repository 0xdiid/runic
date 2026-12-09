// Region allocation (docs/mvd/ROOM-BUILDER-SPEC.md §2 "Region"): rooms/regions.json maps slug -> map
// square. A new slug gets the next free square and the entry is never reused or removed (a retired room
// keeps its square). Order: mapX 5, 7, 9, 11, 13 by mapY 5, 7, ... 63, every other square on both axes,
// so two rooms are at least 64 + 2 x 8 tiles apart and never in one scene (the client draws 104 x 104
// tiles around the player). Nothing of the stock cache lies below mapX 15; the
// world build still refuses a square the stock maps index has.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { REGION_SIZE } from "./room-model.ts";

export { REGION_MARGIN, REGION_SIZE } from "./room-model.ts";

export type RegionSquare = { mapX: number; mapY: number };
export type Regions = Record<string, RegionSquare>;

export const FIRST_SQUARE: RegionSquare = { mapX: 5, mapY: 5 };
const MAP_XS = [5, 7, 9, 11, 13];
const MAP_Y_MAX = 63;

export function readRegions(file: string): Regions {
    if (!existsSync(file)) return {};
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${file}: not an object`);
    const out: Regions = {};
    for (const [slug, v] of Object.entries(parsed as Record<string, unknown>)) {
        const sq = v as Partial<RegionSquare>;
        if (!Number.isInteger(sq?.mapX) || !Number.isInteger(sq?.mapY)) throw new Error(`${file}: ${slug} is not {mapX, mapY}`);
        out[slug] = { mapX: sq.mapX!, mapY: sq.mapY! };
    }
    return out;
}

export function writeRegions(file: string, regions: Regions): void {
    const sorted = Object.fromEntries(Object.entries(regions).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(file, JSON.stringify(sorted, null, 2) + "\n");
}

export const squareKey = (s: RegionSquare): string => `${s.mapX},${s.mapY}`;

export function ownerOf(regions: Regions, s: RegionSquare): string | undefined {
    return Object.entries(regions).find(([, v]) => v.mapX === s.mapX && v.mapY === s.mapY)?.[0];
}

/** The next square no slug holds, in allocation order; never a square from the list even if its room is gone. */
export function nextFreeSquare(regions: Regions): RegionSquare {
    const used = new Set(Object.values(regions).map(squareKey));
    for (const mapX of MAP_XS) for (let mapY = FIRST_SQUARE.mapY; mapY <= MAP_Y_MAX; mapY += 2) if (!used.has(`${mapX},${mapY}`)) return { mapX, mapY };
    throw new Error("regions.json: no free square left in the allocation range");
}

/** A room of w x h tiles centred in its square, inside the margin. */
export function centredOrigin(w: number, h: number): { originX: number; originY: number } {
    return { originX: Math.floor((REGION_SIZE - w) / 2), originY: Math.floor((REGION_SIZE - h) / 2) };
}

// Exterior rooms (ADR 0016) own the 3 x 3 block of squares round their own: their vista is drawn in the eight
// neighbours. They are allocated in a band of their own, clear of the rooms above (mapY <= 63) and of the stock
// cache (mapX >= 15): centres mapX 1, 4, 7, 10, 13 by mapY 66, 69, ... 198, so two blocks never touch.
const VISTA_XS = [1, 4, 7, 10, 13];
export const VISTA_FIRST_Y = 66;
const VISTA_Y_MAX = 198;

/** Whether a square is the centre of a vista block. */
export const isVistaSquare = (s: RegionSquare): boolean => VISTA_XS.includes(s.mapX) && s.mapY >= VISTA_FIRST_Y && s.mapY <= VISTA_Y_MAX && (s.mapY - VISTA_FIRST_Y) % 3 === 0;

/** The next vista-block centre no slug holds. */
export function nextFreeVistaSquare(regions: Regions): RegionSquare {
    const used = new Set(Object.values(regions).map(squareKey));
    for (let mapY = VISTA_FIRST_Y; mapY <= VISTA_Y_MAX; mapY += 3) for (const mapX of VISTA_XS) if (!used.has(`${mapX},${mapY}`)) return { mapX, mapY };
    throw new Error("regions.json: no free vista square left");
}
