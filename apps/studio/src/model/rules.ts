// Placement geometry and the validation rules the editor enforces as you work (a subset of world-authoring's
// `check` that keeps the canvas honest): footprints and rotation, wall edges and corners, solid overlap, shell
// tiles and exit facings, and the host's reachability walk. The geometry and the walk are world-authoring
// room-model.ts's, applied to the editor's library rows.
//
// Conventions: x west → east, y south → north; wall rotation 0 = west edge, 1 = north, 2 = east, 3 = south;
// a WALL_CORNER with rotation r closes edges r and r+1 (NW, NE, SE, SW); furniture's front (-z) faces south
// at rotation 0 and turns clockwise seen from above.

import {
    boundaryOf,
    closedEdges,
    coversFootprint,
    floorAt,
    footprintTiles as coveredTiles,
    perimeterSides,
    shellTiles,
    solidOf,
    STOREY,
    unreachableTiles,
    walkableOf,
    wallOf,
    type Wall,
} from "../../../../packages/world-authoring/src/room-model.ts";
import { Shape, defaultShape, isBlockedFloor, isDecorationShape, isEdgeShape, isWallShape, type Library, type LibraryObject } from "./library.ts";
import { sizeCeiling, tallPerRoom, tileKey, type Exit, type Facing, type Placement, type Room, type Rot } from "./room.ts";

export type { Exit, Facing, Placement, Room, Rot };
export { boundaryOf, solidOf, STOREY, walkableOf };

export type Edge = "W" | "N" | "E" | "S";
export const EDGES: Edge[] = ["W", "N", "E", "S"];
export const edgeOfRot = (rot: number): Edge => EDGES[rot & 3];
export const rotOfEdge = (e: Edge): Rot => EDGES.indexOf(e) as Rot;
export const FACING_OF_EDGE: Record<Edge, Facing> = { W: "west", N: "north", E: "east", S: "south" };
export const EDGE_OF_FACING: Record<Facing, Edge> = { west: "W", north: "N", east: "E", south: "S" };

export function wallEdges(p: Placement, lib: Library): Edge[] {
    const o = byKey(lib).get(p.object);
    const shape = p.shape ?? (o ? defaultShape(o) : Shape.NORMAL);
    if (shape === Shape.WALL_CORNER) return [edgeOfRot(p.rot), edgeOfRot(p.rot + 1)];
    if (isEdgeShape(shape)) return [edgeOfRot(p.rot)];
    return [];
}

export function frontOf(rot: Rot): Facing {
    return (["south", "west", "north", "east"] as Facing[])[rot];
}

export function byKey(lib: Library): Map<string, LibraryObject> {
    return new Map(lib.objects.map((o) => [o.key, o]));
}

export function shapeOf(p: Placement, lib: Library): number {
    const o = byKey(lib).get(p.object);
    return p.shape ?? (o ? defaultShape(o) : Shape.NORMAL);
}

export function footprintOf(o: LibraryObject, rot: Rot): { w: number; h: number } {
    return rot === 1 || rot === 3 ? { w: o.footprint.h, h: o.footprint.w } : { w: o.footprint.w, h: o.footprint.h };
}

/** Tiles a placement covers (anchored at its south-west tile). Walls and decorations cover their tile only. */
export function footprintTiles(p: Placement, lib: Library): Array<{ x: number; y: number }> {
    const o = byKey(lib).get(p.object);
    if (!o) return [{ x: p.x, y: p.y }];
    return coveredTiles({ ...p, shape: shapeOf(p, lib), lib: { sizeX: o.footprint.w, sizeY: o.footprint.h } });
}

export const inBounds = (room: Room, x: number, y: number): boolean => x >= 0 && y >= 0 && x < room.size.w && y < room.size.h;

export const isShellTile = (room: Room, x: number, y: number): boolean => inBounds(room, x, y) && (x === 0 || y === 0 || x === room.size.w - 1 || y === room.size.h - 1);

/** Outward edges of a shell tile (two at a corner), none for an interior tile. */
export function outwardEdges(room: Room, x: number, y: number): Edge[] {
    return inBounds(room, x, y) ? perimeterSides(room, x, y).map((f) => EDGE_OF_FACING[f]) : [];
}

/** A placement that owns its footprint (no second solid object may share it). */
export function isSolid(p: Placement, lib: Library): boolean {
    const o = byKey(lib).get(p.object);
    return !!o && solidOf({ ...p, lib: o }) && coversFootprint(shapeOf(p, lib));
}

/** A placement the walk does not pass: its footprint or its edges (walls) block. */
export function blocksWalk(p: Placement, lib: Library): boolean {
    const o = byKey(lib).get(p.object);
    return !!o && !walkableOf({ ...p, lib: o });
}

export type Problem = { level: "error" | "warning"; message: string; x?: number; y?: number; index?: number };

/**
 * Why `p` cannot be added to `room` (empty when it can). Solid footprints may not overlap; one tile holds at
 * most one wall piece per edge; decorations need a wall on their edge; everything must be inside the room.
 */
export function placementProblems(room: Room, lib: Library, p: Placement, ignoreIndex = -1): Problem[] {
    const out: Problem[] = [];
    const o = byKey(lib).get(p.object);
    if (!o) return [{ level: "error", message: `unknown object "${p.object}"`, x: p.x, y: p.y }];
    const shape = shapeOf(p, lib);
    if (!o.shapes.includes(shape)) out.push({ level: "error", message: `${o.name} has no shape ${shape}`, x: p.x, y: p.y });
    const tiles = footprintTiles(p, lib);
    for (const t of tiles) if (!inBounds(room, t.x, t.y)) out.push({ level: "error", message: `${o.name} leaves the room at ${t.x},${t.y}`, x: t.x, y: t.y });
    const others = room.placements.filter((_, i) => i !== ignoreIndex);
    if (coversFootprint(shape) && solidOf({ ...p, lib: o })) {
        const occupied = solidTiles(others, lib);
        for (const t of tiles) {
            const hit = occupied.get(tileKey(t.x, t.y));
            if (hit) out.push({ level: "error", message: `${o.name} overlaps ${hit} at ${t.x},${t.y}`, x: t.x, y: t.y });
        }
    }
    if (isWallShape(shape)) {
        const mine = wallEdges(p, lib);
        for (const q of others) {
            if (q.x !== p.x || q.y !== p.y || !isWallShape(shapeOf(q, lib))) continue;
            const theirs = wallEdges(q, lib);
            for (const e of mine) if (theirs.includes(e)) out.push({ level: "error", message: `a wall already closes the ${e} edge of ${p.x},${p.y}`, x: p.x, y: p.y });
        }
    }
    if (isDecorationShape(shape)) {
        const e = edgeOfRot(p.rot);
        const wall = [...others, ...impliedShell({ ...room, placements: others }, lib)].some((q) => q.x === p.x && q.y === p.y && isWallShape(shapeOf(q, lib)) && wallEdges(q, lib).includes(e));
        if (!wall) out.push({ level: "warning", message: `${o.name} on the ${e} edge of ${p.x},${p.y} has no wall behind it`, x: p.x, y: p.y });
    }
    return out;
}

/** tile key → object name for every solid footprint tile (what may not share a tile) */
export function solidTiles(placements: Placement[], lib: Library): Map<string, string> {
    const m = new Map<string, string>();
    const objs = byKey(lib);
    for (const p of placements) {
        if (!isSolid(p, lib)) continue;
        for (const t of footprintTiles(p, lib)) m.set(tileKey(t.x, t.y), objs.get(p.object)?.name ?? p.object);
    }
    return m;
}

/**
 * Add a wall piece on `edge` of (x, y), merging with a straight wall of the same object on an adjacent edge
 * into a WALL_CORNER (the layout's rule: a tile holds one wall object, so an L becomes a corner piece).
 * Returns the placement to add and the index to remove (merged), or a problem.
 */
export function wallPlacement(room: Room, lib: Library, object: string, x: number, y: number, edge: Edge): { add: Placement; remove?: number } | Problem {
    const o = byKey(lib).get(object);
    if (!o) return { level: "error", message: `unknown object "${object}"` };
    if (!o.shapes.includes(Shape.WALL)) return { level: "error", message: `${o.name} is not a wall` };
    if (!inBounds(room, x, y)) return { level: "error", message: `${x},${y} is outside the room`, x, y };
    const rot = rotOfEdge(edge);
    const existing = room.placements.map((p, i) => ({ p, i })).filter(({ p }) => p.x === x && p.y === y && isWallShape(shapeOf(p, lib)));
    for (const { p, i } of existing) {
        const edges = wallEdges(p, lib);
        if (edges.includes(edge)) return { level: "error", message: `a wall already closes the ${edge} edge of ${x},${y}`, x, y };
        if (shapeOf(p, lib) === Shape.WALL && p.object === object && o.shapes.includes(Shape.WALL_CORNER)) {
            const other = edges[0];
            // corner rotation r closes edges r and r+1
            const a = rotOfEdge(other), b = rot;
            if ((a + 1) % 4 === b) return { add: { object, x, y, rot: a, shape: Shape.WALL_CORNER }, remove: i };
            if ((b + 1) % 4 === a) return { add: { object, x, y, rot: b, shape: Shape.WALL_CORNER }, remove: i };
        }
    }
    return { add: { object, x, y, rot } };
}

/** Tiles on a straight run between two tiles (inclusive); a diagonal drag snaps to its longer axis. */
export function runTiles(x0: number, y0: number, x1: number, y1: number): Array<{ x: number; y: number }> {
    const out: Array<{ x: number; y: number }> = [];
    if (Math.abs(x1 - x0) >= Math.abs(y1 - y0)) {
        const s = Math.sign(x1 - x0) || 1;
        for (let x = x0; s > 0 ? x <= x1 : x >= x1; x += s) out.push({ x, y: y0 });
    } else {
        const s = Math.sign(y1 - y0) || 1;
        for (let y = y0; s > 0 ? y <= y1 : y >= y1; y += s) out.push({ x: x0, y });
    }
    return out;
}

/**
 * The shell world-authoring fills in (room.ts resolvePlacements, room-model.ts shellTiles). The editor draws
 * these lighter and never stores them.
 */
export function impliedShell(room: Room, lib: Library): Placement[] {
    const shell = byKey(lib).get(room.shell);
    if (!shell) return [];
    const wallTiles = new Set<string>();
    for (const p of room.placements) if (isWallShape(shapeOf(p, lib))) wallTiles.add(tileKey(p.x, p.y));
    return shellTiles(room, wallTiles, shell.shapes.includes(Shape.WALL_CORNER)).map((t) => ({ object: room.shell, ...t }));
}

/** An open room (a clearing, a field): boundary "none", so no walls are filled in. */
export const isOpenAir = (room: Pick<Room, "shell" | "boundary">): boolean => boundaryOf(room) === "none";

/** The file's placements plus the implied shell: what the build and the host see. */
export function effectivePlacements(room: Room, lib: Library): Placement[] {
    return [...room.placements, ...impliedShell(room, lib)];
}

/** Exit rules: on the shell, facing outward, a destination that is another known room, names present. */
export function exitProblems(room: Room, e: Exit, knownSlugs: string[], index?: number): Problem[] {
    const out: Problem[] = [];
    const tag = (message: string): Problem => ({ level: "error", message, x: e.x, y: e.y, index });
    const open = isOpenAir(room);
    if (!isShellTile(room, e.x, e.y)) out.push(tag(`exit "${e.name}" at ${e.x},${e.y} is not on the ${open ? "room's edge" : "shell"}`));
    else if (!outwardEdges(room, e.x, e.y).includes(EDGE_OF_FACING[e.facing])) out.push(tag(`exit "${e.name}" faces ${e.facing} but ${e.x},${e.y} has no ${e.facing} ${open ? "edge" : "wall"}`));
    if (!e.name.trim()) out.push(tag(`exit at ${e.x},${e.y} has no name`));
    if (!e.back?.trim()) out.push({ level: "warning", message: `exit "${e.name}" has no return name (the destination's exit back here)`, x: e.x, y: e.y, index });
    if (e.to === room.slug) out.push(tag(`exit "${e.name}" leads to this room`));
    else if (!knownSlugs.includes(e.to)) out.push({ level: "warning", message: `exit "${e.name}" leads to "${e.to}", which is not a room in rooms/`, x: e.x, y: e.y, index });
    return out;
}

export type Collision = { blocked: Set<string>; edges: Set<string> };

/**
 * tile key → what blocks it, with the host's semantics (world-authoring hostData): the footprint of every
 * placement the walk does not pass (`walkable`, placement then object, else not solid), and floors no one
 * walks on (water).
 */
export function blockedTiles(room: Room, lib: Library): Map<string, string> {
    const m = new Map<string, string>();
    const objs = byKey(lib);
    for (const p of room.placements) {
        const o = objs.get(p.object);
        if (!o || !coversFootprint(shapeOf(p, lib)) || walkableOf({ ...p, lib: o })) continue;
        for (const t of footprintTiles(p, lib)) if (!m.has(tileKey(t.x, t.y))) m.set(tileKey(t.x, t.y), o.name);
    }
    for (let y = 0; y < room.size.h; y++)
        for (let x = 0; x < room.size.w; x++) {
            const f = floorAt(room, x, y);
            if (isBlockedFloor(lib, f) && !m.has(tileKey(x, y))) m.set(tileKey(x, y), lib.floors.find((q) => q.key === f)?.name.toLowerCase() ?? f);
        }
    return m;
}

/** The walls of the placements (file and shell) the walk does not pass, as hostData lists them. */
function walls(room: Room, lib: Library): Wall[] {
    const objs = byKey(lib);
    return effectivePlacements(room, lib).flatMap((p) => {
        const o = objs.get(p.object);
        const w = o && !walkableOf({ ...p, lib: o }) ? wallOf({ ...p, shape: shapeOf(p, lib) }) : undefined;
        return w ? [w] : [];
    });
}

/** Blocked tiles and closed edges ("x,y,E") with the host's semantics. */
export function collision(room: Room, lib: Library): Collision {
    return { blocked: new Set(blockedTiles(room, lib).keys()), edges: closedEdges(walls(room, lib)) };
}

/** Free tiles the spawn cannot reach, as the host walks (world-authoring hostData). */
export function unreachable(room: Room, lib: Library): string[] {
    const bounds = { x0: 0, y0: 0, x1: room.size.w - 1, y1: room.size.h - 1 };
    return unreachableTiles({ anchor: room.spawn, bounds, blocked: blockedTiles(room, lib).keys(), walls: walls(room, lib) });
}

/** Everything the editor can tell without the CLI: a local `check`. */
export function roomProblems(room: Room, lib: Library, knownSlugs: string[]): Problem[] {
    const out: Problem[] = [];
    const objs = byKey(lib);
    const floors = new Set(lib.floors.map((f) => f.key));
    if (!floors.has(room.floor.default)) out.push({ level: "error", message: `floor "${room.floor.default}" is not in the library` });
    for (const [k, f] of Object.entries(room.floor.tiles ?? {})) if (!floors.has(f)) out.push({ level: "error", message: `floor "${f}" at ${k} is not in the library` });
    const boundary = boundaryOf(room);
    if (boundary !== "none" && !objs.get(room.shell)?.shapes.includes(Shape.WALL)) out.push({ level: "error", message: `the outer wall "${room.shell}" is not a wall object` });
    if (boundary === "partial" && !room.shellSides?.length) out.push({ level: "error", message: "some sides walled, but no side is chosen" });
    if (room.outdoor?.ground !== undefined && lib.floors.find((f) => f.key === room.outdoor!.ground)?.kind !== "underlay") out.push({ level: "error", message: `the ground "${room.outdoor.ground}" is not a ground floor` });
    room.placements.forEach((p, i) => {
        for (const pr of placementProblems({ ...room, placements: room.placements.slice(0, i) }, lib, p)) out.push({ ...pr, index: i });
    });
    const blocked = blockedTiles(room, lib);
    const solid = solidTiles(room.placements, lib);
    const spawnKey = tileKey(room.spawn.x, room.spawn.y);
    if (!inBounds(room, room.spawn.x, room.spawn.y)) out.push({ level: "error", message: `spawn ${room.spawn.x},${room.spawn.y} is outside the room` });
    else if (blocked.has(spawnKey) || solid.has(spawnKey)) out.push({ level: "error", message: `spawn ${room.spawn.x},${room.spawn.y} is on ${blocked.get(spawnKey) ?? solid.get(spawnKey)}` });
    const tall = room.placements.filter((p) => (objs.get(p.object)?.height ?? 0) > STOREY).length;
    const tallMax = tallPerRoom(room);
    if (tall > tallMax) out.push({ level: "error", message: `${tall} tall objects (over a storey); this room holds at most ${tallMax}` });
    else if (tall > tallMax / 2) out.push({ level: "warning", message: `${tall} tall objects (over a storey); more than ${tallMax / 2} is heavy to draw` });
    const cap = sizeCeiling(room);
    if (room.size.w > cap || room.size.h > cap) out.push({ level: "error", message: `the room is ${room.size.w} x ${room.size.h}; ${room.vista ? "" : "without a vista "}it may be at most ${cap} x ${cap}` });
    if (room.vista && !room.outdoor) out.push({ level: "error", message: "a vista needs an open-air room (turn Open air on)" });
    const ok = new Set(room.unreachableOk ?? []);
    const unr = unreachable(room, lib).filter((k) => !ok.has(k));
    if (unr.length) out.push({ level: "warning", message: `${unr.length} free tile(s) unreachable from spawn: ${unr.slice(0, 8).join(" ")}${unr.length > 8 ? " …" : ""}` });
    const placed = new Set<string>();
    for (const p of effectivePlacements(room, lib)) for (const t of footprintTiles(p, lib)) placed.add(tileKey(t.x, t.y));
    for (const [k, s] of Object.entries(room.specials)) {
        for (const t of [{ x: s.x, y: s.y }, ...(s.tiles ?? [])]) {
            if (!placed.has(tileKey(t.x, t.y))) out.push({ level: "error", message: `special "${k}" at ${t.x},${t.y} is not on a placed object`, x: t.x, y: t.y });
        }
        if (!s.say.trim()) out.push({ level: "error", message: `special "${k}" has no line`, x: s.x, y: s.y });
    }
    room.exits.forEach((e, i) => {
        out.push(...exitProblems(room, e, knownSlugs, i));
        const b = blocked.get(tileKey(e.x, e.y));
        if (b) out.push({ level: "error", message: `exit "${e.name}" at ${e.x},${e.y} is on ${b}`, x: e.x, y: e.y, index: i });
    });
    const seen = new Set<string>();
    for (const e of room.exits) {
        const k = tileKey(e.x, e.y);
        if (seen.has(k)) out.push({ level: "error", message: `two exits on ${k}`, x: e.x, y: e.y });
        seen.add(k);
    }
    return out;
}
