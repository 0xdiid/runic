// Rooms have no preset size (ADR 0016): an edit at or past an edge grows the room on that side in GROW_STEP
// chunks, "Fit to content" trims empty margins, and the Room tab shows the size against its ceiling with an
// estimate of what the bundle costs to store on chain. Growth and trimming are one undoable batch: the
// `resize` op (everything shifted, the region origin moved so content keeps its world tile) plus the exits and
// perimeter wall pieces on a moved side carried to the new edge.

import { isEdgeShape, type Library } from "./library.ts";
import { apply, type Op } from "./ops.ts";
import { GROW_STEP, MIN_SIZE, sizeCeiling, type Facing, type Region, type Room, type Vista } from "./room.ts";
import { isUnpinned, originFits, REGION_SIZE } from "../../../../packages/world-authoring/src/room-model.ts";
import { blocksWalk, footprintTiles, shapeOf, wallEdges, type Edge } from "./rules.ts";

/** The region after a resize: the origin moves by (-dx, -dy) so content keeps its world tile; re-centred when that no longer fits. */
function regionAfter(room: Room, w: number, h: number, dx: number, dy: number): Region | undefined {
    if (!room.region) return undefined;
    const moved = { ...room.region, originX: room.region.originX - dx, originY: room.region.originY - dy };
    if (originFits({ vista: room.vista, size: { w, h } }, moved) || !isUnpinned(room)) return moved;
    return { ...room.region, originX: Math.floor((REGION_SIZE - w) / 2), originY: Math.floor((REGION_SIZE - h) / 2) };
}

/** Index ops that carry exits and outward perimeter wall pieces on a side to that side's new position (old coordinates). */
function edgeCarry(room: Room, lib: Library, to: { west: number; east: number; south: number; north: number }, after: (x: number, y: number) => { x: number; y: number }): Op[] {
    const ops: Op[] = [];
    const { w, h } = room.size;
    const sideAt = (x: number, y: number, facing: Facing) =>
        (facing === "west" && x === 0) || (facing === "east" && x === w - 1) || (facing === "south" && y === 0) || (facing === "north" && y === h - 1);
    const target = (x: number, y: number, facing: Facing) => {
        if (facing === "west") return { x: to.west, y };
        if (facing === "east") return { x: to.east, y };
        if (facing === "south") return { x, y: to.south };
        return { x, y: to.north };
    };
    room.exits.forEach((e, index) => {
        if (!sideAt(e.x, e.y, e.facing)) return;
        const t = target(e.x, e.y, e.facing);
        if (t.x === e.x && t.y === e.y) return;
        const p = after(t.x, t.y);
        ops.push({ type: "setExit", index, exit: { ...e, x: p.x, y: p.y } });
    });
    const FACE: Record<Edge, Facing> = { W: "west", N: "north", E: "east", S: "south" };
    room.placements.forEach((pl, index) => {
        let shape: number;
        try {
            shape = shapeOf(pl, lib);
        } catch {
            return;
        }
        if (!isEdgeShape(shape)) return;
        const edges = wallEdges(pl, lib);
        if (edges.length !== 1) return; // corners stay where they are
        const facing = FACE[edges[0]];
        if (!sideAt(pl.x, pl.y, facing)) return;
        const t = target(pl.x, pl.y, facing);
        if (t.x === pl.x && t.y === pl.y) return;
        const p = after(t.x, t.y);
        ops.push({ type: "move", index, x: p.x, y: p.y });
    });
    return ops;
}

/**
 * The op that grows the room so `tiles` (room-local, possibly outside) fit: each side in GROW_STEP chunks, never
 * past the ceiling. Undefined when they already fit (or the room cannot grow at all). Tiles past the ceiling stay
 * outside; the caller drops them.
 */
export function growFor(room: Room, lib: Library, tiles: Array<{ x: number; y: number }>): Op | undefined {
    if (!tiles.length) return undefined;
    const { w, h } = room.size;
    const cap = sizeCeiling(room);
    let minX = 0, minY = 0, maxX = w - 1, maxY = h - 1;
    for (const t of tiles) {
        minX = Math.min(minX, t.x);
        minY = Math.min(minY, t.y);
        maxX = Math.max(maxX, t.x);
        maxY = Math.max(maxY, t.y);
    }
    const chunk = (n: number) => (n > 0 ? Math.ceil(n / GROW_STEP) * GROW_STEP : 0);
    let west = chunk(-minX), east = chunk(maxX - (w - 1)), south = chunk(-minY), north = chunk(maxY - (h - 1));
    // clamp to the ceiling: the side asked for most keeps the most
    const fit = (a: number, b: number, room0: number): [number, number] => {
        let spare = cap - room0;
        if (spare <= 0) return [0, 0];
        if (a + b <= spare) return [a, b];
        const first = Math.min(a >= b ? a : b, spare);
        spare -= first;
        const second = Math.min(a >= b ? b : a, spare);
        return a >= b ? [first, second] : [second, first];
    };
    [west, east] = fit(west, east, w);
    [south, north] = fit(south, north, h);
    if (!west && !east && !south && !north) return undefined;
    const nw = w + west + east, nh = h + south + north;
    const region = regionAfter(room, nw, nh, west, south);
    const resize: Op = { type: "resize", w: nw, h: nh, dx: west, dy: south, ...(region ? { region } : {}) };
    // exits and wall pieces on a grown side move to its new edge (in the resized room's coordinates)
    const carry = edgeCarry(room, lib, { west: -west, east: w - 1 + east, south: -south, north: h - 1 + north }, (x, y) => ({ x: x + west, y: y + south }));
    return { type: "batch", ops: [resize, ...carry] };
}

/** The bounding box of everything authored in the room (exits and perimeter wall pieces count along their edge only). */
export function contentBounds(room: Room, lib: Library): { x0: number; y0: number; x1: number; y1: number } | undefined {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (x: number, y: number) => {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
    };
    const key = (k: string) => k.split(",").map(Number) as [number, number];
    for (const p of room.placements) {
        let edge = false;
        try {
            edge = isEdgeShape(shapeOf(p, lib)) && wallEdges(p, lib).length === 1;
        } catch {
            /* unknown object: its tile */
        }
        if (edge) continue;
        for (const t of footprintTiles(p, lib)) add(t.x, t.y);
    }
    for (const k of Object.keys(room.floor.tiles ?? {})) add(...key(k));
    for (const [k, v] of Object.entries(room.heights ?? {})) if (v) add(...key(k));
    for (const s of Object.values(room.specials)) for (const t of [s, ...(s.tiles ?? [])]) add(t.x, t.y);
    for (const k of room.outdoor?.roofed ?? []) add(...key(k));
    add(room.spawn.x, room.spawn.y);
    // exits and edge pieces: only the coordinate along their side
    for (const e of room.exits) {
        if (e.facing === "west" || e.facing === "east") (y0 = Math.min(y0, e.y)), (y1 = Math.max(y1, e.y));
        else (x0 = Math.min(x0, e.x)), (x1 = Math.max(x1, e.x));
    }
    return x0 === Infinity ? undefined : { x0, y0, x1, y1 };
}

/** The op that trims the room to its content plus a one-tile border (at least MIN_SIZE); undefined when nothing to trim. */
export function fitToContent(room: Room, lib: Library): Op | undefined {
    const b = contentBounds(room, lib);
    if (!b) return undefined;
    const { w, h } = room.size;
    const x0 = Math.max(0, b.x0 - 1), y0 = Math.max(0, b.y0 - 1);
    let x1 = Math.min(w - 1, b.x1 + 1), y1 = Math.min(h - 1, b.y1 + 1);
    if (x1 - x0 + 1 < MIN_SIZE) x1 = Math.min(w - 1, x0 + MIN_SIZE - 1);
    if (y1 - y0 + 1 < MIN_SIZE) y1 = Math.min(h - 1, y0 + MIN_SIZE - 1);
    const nw = x1 - x0 + 1, nh = y1 - y0 + 1;
    if (nw === w && nh === h) return undefined;
    // carry exits and edge pieces in first (old coordinates), then resize
    const carry = edgeCarry(room, lib, { west: x0, east: x1, south: y0, north: y1 }, (x, y) => ({ x, y }));
    const region = regionAfter(room, nw, nh, -x0, -y0);
    return { type: "batch", ops: [...carry, { type: "resize", w: nw, h: nh, dx: -x0, dy: -y0, ...(region ? { region } : {}) }] };
}

// ------------------------------------------------------------------ cost (Room tab)

/** BundleStore (the deployed contract; source in the archive tag): 24,000-byte SSTORE2 chunks. */
export const CHUNK = 24_000;
/** One map square's terrain.bin: every tile of 64 x 64 x 4 levels (measured 57.5-62.8 KB). */
export const TERRAIN_BYTES = 58_000;

export type Cost = { bytes: number; gas: number; files: Record<string, number>; warn: string | null; ceiling: number };

/**
 * An estimate of the bundle's bytes and the gas to store them (no build): terrain is a fixed square, the rest
 * scales with content. Gas per file: a transaction (21,000), calldata (~16 / byte), code deposit (200 / byte) and
 * per chunk a CREATE and a pointer slot (~60,000).
 */
export function estimateCost(room: Room, lib: Library, roomJsonBytes: number): Cost {
    const blocked = new Set<string>();
    for (const p of room.placements) {
        try {
            if (blocksWalk(p, lib)) for (const t of footprintTiles(p, lib)) blocked.add(`${t.x},${t.y}`);
        } catch {
            /* unknown object */
        }
    }
    const { w, h } = room.size;
    const vistaLocs = room.vista ? Math.round((REGION_SIZE * REGION_SIZE - w * h) * 0.12) : 0;
    const text = [...room.narration.enter, ...room.narration.look, ...Object.values(room.specials).map((s) => s.say)].join("").length;
    const files: Record<string, number> = {
        "terrain.bin": TERRAIN_BYTES + (room.vista ? 4_500 : 0),
        "locs.bin": 8 + 3 * room.placements.length + 3 * vistaLocs,
        "room.json": roomJsonBytes,
        "host.json": 900 + 14 * blocked.size + Math.round(text * 1.15) + 40 * Object.keys(room.specials).length + 80 * room.exits.length,
        "manifest.json": room.vista ? 1_550 : 1_350,
    };
    let bytes = 0, gas = 0;
    for (const b of Object.values(files)) {
        bytes += b;
        gas += 21_000 + 216 * b + Math.ceil(b / CHUNK) * 60_000;
    }
    const ceiling = sizeCeiling(room);
    const warnAt = room.vista ? 48 : 40;
    const big = Math.max(w, h);
    const warn = big >= ceiling ? `at the ceiling (${ceiling} x ${ceiling})` : big >= warnAt ? `large: ${ceiling - big} tiles of growth left` : null;
    return { bytes, gas, files, warn, ceiling };
}

/** A new vista: the same biome all round, a fresh seed. */
export function newVista(biome = "forest", seed = Math.floor(Math.random() * 0xffffffff)): Vista {
    return { seed: seed >>> 0, sides: { north: biome, east: biome, south: biome, west: biome } };
}

/**
 * An edit that may reach past the room's edge: grows the room first (one batch, one undo step) so `tiles` fit,
 * then builds the edit against the grown room with its coordinates shifted by the growth. `make` gets the grown
 * room and the shift and returns the edit (null: nothing to do).
 */
export function grownEdit(room: Room, lib: Library, tiles: Array<{ x: number; y: number }>, make: (grown: Room, dx: number, dy: number) => Op | null): Op | null {
    const outside = tiles.filter((t) => t.x < 0 || t.y < 0 || t.x >= room.size.w || t.y >= room.size.h);
    const grow = outside.length ? growFor(room, lib, outside) : undefined;
    if (!grow || grow.type !== "batch" || grow.ops[0].type !== "resize") return make(room, 0, 0);
    const r = grow.ops[0];
    const grown = apply(room, grow);
    const op = make(grown, r.dx, r.dy);
    return op ? { type: "batch", ops: [grow, op] } : null;
}

/** Whether an edit at a room-local tile could grow the room to reach it (within one step of an edge, under the ceiling). */
export function canGrowTo(room: Room, x: number, y: number): boolean {
    const { w, h } = room.size;
    if (x >= 0 && y >= 0 && x < w && y < h) return true;
    if (x < -GROW_STEP || y < -GROW_STEP || x >= w + GROW_STEP || y >= h + GROW_STEP) return false;
    const cap = sizeCeiling(room);
    return (x >= 0 && x < w || w < cap) && (y >= 0 && y < h || h < cap);
}
