// Stable serialisation of a room file: fixed key order at every level, optional keys omitted when empty,
// written by world-authoring's serializeRoom. Saving the same room twice yields identical bytes, so git diffs
// show edits and nothing else.

import type { Exit, Placement, Room, Special } from "./room.ts";
import { parseTileKey } from "./room.ts";
import { serializeRoom as serializeRoomFile } from "../../../../packages/world-authoring/src/room-model.ts";

function orderedPlacement(p: Placement): Placement {
    const out: Placement = { object: p.object, x: p.x, y: p.y, rot: p.rot };
    if (p.shape !== undefined) out.shape = p.shape;
    if (p.solid !== undefined) out.solid = p.solid;
    if (p.walkable !== undefined) out.walkable = p.walkable;
    if (p.id !== undefined) out.id = p.id;
    return out;
}

function orderedExit(e: Exit): Exit {
    const out: Exit = { name: e.name, x: e.x, y: e.y, facing: e.facing, to: e.to };
    if (e.back !== undefined && e.back !== "") out.back = e.back;
    return out;
}

function orderedSpecial(s: Special): Special {
    const out: Special = { x: s.x, y: s.y, say: s.say };
    if (s.tiles && s.tiles.length) out.tiles = s.tiles.map((t) => ({ x: t.x, y: t.y }));
    return out;
}

export function compareTileKeys(a: string, b: string): number {
    const p = parseTileKey(a), q = parseTileKey(b);
    return p.y - q.y || p.x - q.x;
}

/** The room with every object rebuilt in canonical key order (a deep copy); empty optionals dropped. */
export function canonical(room: Room): Room {
    const out: Room = {
        schema: 1,
        slug: room.slug,
        name: room.name,
        size: { w: room.size.w, h: room.size.h },
        floor: { default: room.floor.default },
        shell: room.shell,
        placements: room.placements.map(orderedPlacement),
        spawn: { x: room.spawn.x, y: room.spawn.y, facing: room.spawn.facing },
        specials: {},
        narration: { enter: [...room.narration.enter], look: [...room.narration.look] },
        exits: room.exits.map(orderedExit),
        status: room.status,
        chain: { roomId: room.chain.roomId, proposeTx: room.chain.proposeTx, eta: room.chain.eta, liveBlock: room.chain.liveBlock, pin: room.chain.pin },
    };
    if (room.region) out.region = { mapX: room.region.mapX, mapY: room.region.mapY, originX: room.region.originX, originY: room.region.originY, level: room.region.level };
    // tile and special maps keep their insertion order (world-authoring's serializer does too, so a file it
    // rewrites after allocating the region comes back byte-identical)
    const tileKeys = Object.keys(room.floor.tiles ?? {});
    if (tileKeys.length) {
        const tiles: Record<string, string> = {};
        for (const k of tileKeys) tiles[k] = room.floor.tiles![k];
        out.floor.tiles = tiles;
    }
    const shapeKeys = Object.keys(room.floor.shapes ?? {});
    if (shapeKeys.length) {
        const shapes: Record<string, { shape: number; rot: number }> = {};
        for (const k of shapeKeys) shapes[k] = { shape: room.floor.shapes![k].shape, rot: room.floor.shapes![k].rot };
        out.floor.shapes = shapes;
    }
    // heights: insertion order, zeros kept as written (world-authoring reads absent and 0 alike)
    const heightKeys = Object.keys(room.heights ?? {});
    if (heightKeys.length) {
        const heights: Record<string, number> = {};
        for (const k of heightKeys) heights[k] = room.heights![k];
        out.heights = heights;
    }
    if (room.boundary !== undefined) out.boundary = room.boundary;
    if (room.shellSides !== undefined) out.shellSides = [...room.shellSides];
    if (room.outdoor !== undefined) {
        const o = room.outdoor;
        const od: NonNullable<Room["outdoor"]> = {};
        if (o.sky !== undefined) od.sky = o.sky;
        if (o.light !== undefined) od.light = o.light;
        if (o.ground !== undefined) od.ground = o.ground;
        if (o.roofed !== undefined) od.roofed = [...o.roofed];
        out.outdoor = od;
    }
    if (room.vista !== undefined) {
        const v = room.vista;
        out.vista = { seed: v.seed, sides: { north: v.sides.north, east: v.sides.east, south: v.sides.south, west: v.sides.west } };
        if (v.depth !== undefined) out.vista.depth = v.depth;
        if (v.pack !== undefined) out.vista.pack = v.pack;
    }
    for (const k of Object.keys(room.specials)) out.specials[k] = orderedSpecial(room.specials[k]);
    if (room.unreachableOk && room.unreachableOk.length) out.unreachableOk = [...room.unreachableOk].sort(compareTileKeys);
    if (room.fx !== undefined) out.fx = room.fx;
    if (room.notes !== undefined && room.notes !== "") out.notes = room.notes;
    return out;
}

/** world-authoring's room file bytes (what `check` rewrites rooms with) of the canonical room. */
export const serializeRoom = (room: Room): string => serializeRoomFile(canonical(room));

export function parseRoom(text: string): Room {
    const v = JSON.parse(text) as Room;
    if (v.schema !== 1) throw new Error(`room schema ${String(v.schema)} is not 1`);
    return v;
}
