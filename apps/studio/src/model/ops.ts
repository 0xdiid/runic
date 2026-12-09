// Edits are operations applied in order (spec §3: place, remove, rotate, set …). Every op has an inverse
// computed against the room it is applied to, so undo/redo is a log, not a stack of snapshots, and M3 can
// ship the same ops over a WebSocket. `apply` never mutates its input.

import type { Boundary, Exit, Facing, Outdoor, Placement, Region, Room, Rot, Special, Status, Vista } from "./room.ts";

// `target` on the index-based ops is the object the index pointed at when the client built the op; the
// service uses it to re-find the placement / exit when another admin's edit shifted the index. `apply`
// ignores it (`withTargets` in state/live.ts fills it in before an op goes on the wire).
export type Op =
    | { type: "place"; placement: Placement }
    | { type: "insert"; index: number; placement: Placement }
    | { type: "remove"; index: number; target?: Placement }
    | { type: "rotate"; index: number; rot: Rot; target?: Placement }
    | { type: "move"; index: number; x: number; y: number; target?: Placement }
    | { type: "setShape"; index: number; shape: number | undefined; target?: Placement }
    | { type: "setFloor"; tiles: Array<{ key: string; floor: string | null }> }
    | { type: "setFloorDefault"; floor: string }
    | { type: "setShell"; shell: string }
    /** the boundary and its sides together (sides only matter for "partial"; null clears them) */
    | { type: "setBoundary"; boundary: Boundary | null; shellSides: Facing[] | null }
    /** null makes the room indoor again */
    | { type: "setOutdoor"; outdoor: Outdoor | null }
    /** terrain heights per tile; null (or 0) clears a tile */
    | { type: "setHeights"; tiles: Array<{ key: string; height: number | null }> }
    /** a placement's solid / walkable overrides; null drops the override (the object's own applies) */
    | { type: "setFlags"; index: number; solid: boolean | null; walkable: boolean | null; target?: Placement }
    | { type: "setSpawn"; spawn: { x: number; y: number; facing: Facing } }
    | { type: "setSpecial"; key: string; special: Special | null }
    | { type: "setNarration"; narration: { enter: string[]; look: string[] } }
    | { type: "setExit"; index: number; exit: Exit; target?: Exit }
    | { type: "addExit"; exit: Exit }
    | { type: "insertExit"; index: number; exit: Exit }
    | { type: "removeExit"; index: number; target?: Exit }
    | { type: "setNotes"; notes: string }
    | { type: "setName"; name: string }
    | { type: "setStatus"; status: Status }
    | { type: "setUnreachableOk"; tiles: string[] }
    /**
     * ADR 0016: a new size, everything shifted by (dx, dy) (a room grown or trimmed on its west / south side), and
     * the region (origin moved so content keeps its world tile; null drops it). Content left outside the new
     * size is an error: trimming only removes empty margins.
     */
    | { type: "resize"; w: number; h: number; dx: number; dy: number; region?: Region | null }
    /** an exterior room's vista (ADR 0016); null removes it */
    | { type: "setVista"; vista: Vista | null }
    | { type: "batch"; ops: Op[] };

function at<T>(xs: T[], i: number, what: string): T {
    if (i < 0 || i >= xs.length) throw new RangeError(`${what} index ${i} out of range (${xs.length})`);
    return xs[i];
}

const shiftKey = (k: string, dx: number, dy: number): string => {
    const [x, y] = k.split(",").map(Number);
    return `${x + dx},${y + dy}`;
};
function shiftMap<T>(m: Record<string, T> | undefined, dx: number, dy: number): Record<string, T> | undefined {
    if (!m) return m;
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(m)) out[shiftKey(k, dx, dy)] = v;
    return out;
}

/** Every tile-addressed part of a room shifted by (dx, dy) and resized; throws if anything falls outside. */
export function resizeRoom(room: Room, w: number, h: number, dx: number, dy: number): Room {
    const out: Room = { ...room, size: { w, h } };
    const bad: string[] = [];
    const chk = (x: number, y: number, what: string) => {
        if (x < 0 || y < 0 || x >= w || y >= h) bad.push(`${what} at ${x},${y}`);
    };
    out.placements = room.placements.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
    out.placements.forEach((p) => chk(p.x, p.y, p.object));
    out.floor = { ...room.floor };
    if (room.floor.tiles) out.floor.tiles = shiftMap(room.floor.tiles, dx, dy);
    if (room.floor.shapes) out.floor.shapes = shiftMap(room.floor.shapes, dx, dy);
    for (const k of Object.keys({ ...out.floor.tiles, ...out.floor.shapes })) chk(...(k.split(",").map(Number) as [number, number]), "floor");
    if (room.heights) {
        out.heights = shiftMap(room.heights, dx, dy);
        for (const k of Object.keys(out.heights!)) chk(...(k.split(",").map(Number) as [number, number]), "height");
    }
    if (room.outdoor?.roofed) out.outdoor = { ...room.outdoor, roofed: room.outdoor.roofed.map((k) => shiftKey(k, dx, dy)) };
    out.spawn = { ...room.spawn, x: room.spawn.x + dx, y: room.spawn.y + dy };
    chk(out.spawn.x, out.spawn.y, "spawn");
    out.specials = {};
    for (const [k, s] of Object.entries(room.specials)) {
        const t = { ...s, x: s.x + dx, y: s.y + dy, ...(s.tiles ? { tiles: s.tiles.map((q) => ({ x: q.x + dx, y: q.y + dy })) } : {}) };
        out.specials[k] = t;
        chk(t.x, t.y, `special ${k}`);
    }
    out.exits = room.exits.map((e) => ({ ...e, x: e.x + dx, y: e.y + dy }));
    out.exits.forEach((e) => chk(e.x, e.y, `exit ${e.name}`));
    if (room.unreachableOk) out.unreachableOk = room.unreachableOk.map((k) => shiftKey(k, dx, dy)).filter((k) => {
        const [x, y] = k.split(",").map(Number);
        return x >= 0 && y >= 0 && x < w && y < h;
    });
    if (bad.length) throw new RangeError(`resize to ${w} x ${h} would leave ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? ` and ${bad.length - 3} more` : ""} outside the room`);
    return out;
}

export function apply(room: Room, op: Op): Room {
    switch (op.type) {
        case "resize": {
            if (!Number.isInteger(op.w) || !Number.isInteger(op.h) || op.w < 1 || op.h < 1) throw new RangeError(`bad size ${op.w} x ${op.h}`);
            const next = resizeRoom(room, op.w, op.h, op.dx, op.dy);
            if (op.region === null) delete next.region;
            else if (op.region !== undefined) next.region = { ...op.region };
            return next;
        }
        case "setVista": {
            const next = { ...room };
            if (op.vista === null) delete next.vista;
            else next.vista = { ...op.vista, sides: { ...op.vista.sides } };
            return next;
        }
        case "place":
            return { ...room, placements: [...room.placements, { ...op.placement }] };
        case "insert": {
            const p = [...room.placements];
            if (op.index < 0 || op.index > p.length) throw new RangeError(`insert index ${op.index}`);
            p.splice(op.index, 0, { ...op.placement });
            return { ...room, placements: p };
        }
        case "remove": {
            at(room.placements, op.index, "placement");
            return { ...room, placements: room.placements.filter((_, i) => i !== op.index) };
        }
        case "rotate": {
            const cur = at(room.placements, op.index, "placement");
            return { ...room, placements: room.placements.map((p, i) => (i === op.index ? { ...cur, rot: op.rot } : p)) };
        }
        case "move": {
            const cur = at(room.placements, op.index, "placement");
            return { ...room, placements: room.placements.map((p, i) => (i === op.index ? { ...cur, x: op.x, y: op.y } : p)) };
        }
        case "setShape": {
            const cur = at(room.placements, op.index, "placement");
            const next: Placement = { ...cur };
            if (op.shape === undefined) delete next.shape;
            else next.shape = op.shape;
            return { ...room, placements: room.placements.map((p, i) => (i === op.index ? next : p)) };
        }
        case "setFloor": {
            const tiles = { ...(room.floor.tiles ?? {}) };
            for (const t of op.tiles) {
                if (t.floor === null) delete tiles[t.key];
                else tiles[t.key] = t.floor;
            }
            const floor = { ...room.floor };
            if (Object.keys(tiles).length) floor.tiles = tiles;
            else delete floor.tiles;
            return { ...room, floor };
        }
        case "setFloorDefault":
            return { ...room, floor: { ...room.floor, default: op.floor } };
        case "setShell":
            return { ...room, shell: op.shell };
        case "setBoundary": {
            const next = { ...room };
            if (op.boundary === null) delete next.boundary;
            else next.boundary = op.boundary;
            if (op.shellSides === null || !op.shellSides.length) delete next.shellSides;
            else next.shellSides = [...op.shellSides];
            return next;
        }
        case "setOutdoor": {
            const next = { ...room };
            if (op.outdoor === null) delete next.outdoor;
            else next.outdoor = { ...op.outdoor, ...(op.outdoor.roofed ? { roofed: [...op.outdoor.roofed] } : {}) };
            return next;
        }
        case "setHeights": {
            const heights = { ...(room.heights ?? {}) };
            for (const t of op.tiles) {
                if (t.height === null || t.height === 0) delete heights[t.key];
                else heights[t.key] = t.height;
            }
            const next = { ...room };
            if (Object.keys(heights).length) next.heights = heights;
            else delete next.heights;
            return next;
        }
        case "setFlags": {
            const cur = at(room.placements, op.index, "placement");
            const p: Placement = { ...cur };
            if (op.solid === null) delete p.solid;
            else p.solid = op.solid;
            if (op.walkable === null) delete p.walkable;
            else p.walkable = op.walkable;
            return { ...room, placements: room.placements.map((q, i) => (i === op.index ? p : q)) };
        }
        case "setSpawn":
            return { ...room, spawn: { ...op.spawn } };
        case "setSpecial": {
            const specials = { ...room.specials };
            if (op.special === null) delete specials[op.key];
            else specials[op.key] = { ...op.special };
            return { ...room, specials };
        }
        case "setNarration":
            return { ...room, narration: { enter: [...op.narration.enter], look: [...op.narration.look] } };
        case "setExit": {
            at(room.exits, op.index, "exit");
            return { ...room, exits: room.exits.map((e, i) => (i === op.index ? { ...op.exit } : e)) };
        }
        case "addExit":
            return { ...room, exits: [...room.exits, { ...op.exit }] };
        case "insertExit": {
            const e = [...room.exits];
            if (op.index < 0 || op.index > e.length) throw new RangeError(`insertExit index ${op.index}`);
            e.splice(op.index, 0, { ...op.exit });
            return { ...room, exits: e };
        }
        case "removeExit": {
            at(room.exits, op.index, "exit");
            return { ...room, exits: room.exits.filter((_, i) => i !== op.index) };
        }
        case "setNotes":
            return { ...room, notes: op.notes };
        case "setName":
            return { ...room, name: op.name };
        case "setStatus":
            return { ...room, status: op.status };
        case "setUnreachableOk": {
            const next = { ...room };
            if (op.tiles.length) next.unreachableOk = [...op.tiles];
            else delete next.unreachableOk;
            return next;
        }
        case "batch":
            return op.ops.reduce(apply, room);
    }
}

/** The op that undoes `op` once it has been applied to `room` (computed before applying). */
export function invert(room: Room, op: Op): Op {
    switch (op.type) {
        case "resize":
            return { type: "resize", w: room.size.w, h: room.size.h, dx: -op.dx, dy: -op.dy, region: room.region ? { ...room.region } : null };
        case "setVista":
            return { type: "setVista", vista: room.vista ? { ...room.vista, sides: { ...room.vista.sides } } : null };
        case "place":
            return { type: "remove", index: room.placements.length };
        case "insert":
            return { type: "remove", index: op.index };
        case "remove":
            return { type: "insert", index: op.index, placement: { ...at(room.placements, op.index, "placement") } };
        case "rotate":
            return { type: "rotate", index: op.index, rot: at(room.placements, op.index, "placement").rot };
        case "move": {
            const p = at(room.placements, op.index, "placement");
            return { type: "move", index: op.index, x: p.x, y: p.y };
        }
        case "setShape":
            return { type: "setShape", index: op.index, shape: at(room.placements, op.index, "placement").shape };
        case "setFloor":
            return { type: "setFloor", tiles: op.tiles.map((t) => ({ key: t.key, floor: room.floor.tiles?.[t.key] ?? null })) };
        case "setFloorDefault":
            return { type: "setFloorDefault", floor: room.floor.default };
        case "setShell":
            return { type: "setShell", shell: room.shell };
        case "setBoundary":
            return { type: "setBoundary", boundary: room.boundary ?? null, shellSides: room.shellSides ? [...room.shellSides] : null };
        case "setOutdoor":
            return { type: "setOutdoor", outdoor: room.outdoor ? { ...room.outdoor } : null };
        case "setHeights":
            return { type: "setHeights", tiles: op.tiles.map((t) => ({ key: t.key, height: room.heights?.[t.key] ?? null })) };
        case "setFlags": {
            const p = at(room.placements, op.index, "placement");
            return { type: "setFlags", index: op.index, solid: p.solid ?? null, walkable: p.walkable ?? null };
        }
        case "setSpawn":
            return { type: "setSpawn", spawn: { ...room.spawn } };
        case "setSpecial":
            return { type: "setSpecial", key: op.key, special: room.specials[op.key] ? { ...room.specials[op.key] } : null };
        case "setNarration":
            return { type: "setNarration", narration: { enter: [...room.narration.enter], look: [...room.narration.look] } };
        case "setExit":
            return { type: "setExit", index: op.index, exit: { ...at(room.exits, op.index, "exit") } };
        case "addExit":
            return { type: "removeExit", index: room.exits.length };
        case "removeExit":
            return { type: "insertExit", index: op.index, exit: { ...at(room.exits, op.index, "exit") } };
        case "insertExit":
            return { type: "removeExit", index: op.index };
        case "setNotes":
            return { type: "setNotes", notes: room.notes ?? "" };
        case "setName":
            return { type: "setName", name: room.name };
        case "setStatus":
            return { type: "setStatus", status: room.status };
        case "setUnreachableOk":
            return { type: "setUnreachableOk", tiles: [...(room.unreachableOk ?? [])] };
        case "batch": {
            // invert each against the state it was applied to, then reverse
            const inverses: Op[] = [];
            let cur = room;
            for (const o of op.ops) {
                inverses.push(invert(cur, o));
                cur = apply(cur, o);
            }
            return { type: "batch", ops: inverses.reverse() };
        }
    }
}

export type LogEntry = { op: Op; inverse: Op; label: string; at: number };

/** Operation log with undo/redo. `room` is always the state after `past`. */
export class OpLog {
    room: Room;
    readonly past: LogEntry[] = [];
    readonly future: LogEntry[] = [];
    /** bumped on every change; a cheap "dirty" marker for autosave */
    version = 0;

    constructor(room: Room) {
        this.room = room;
    }

    do(op: Op, label: string = op.type): Room {
        const inverse = invert(this.room, op);
        this.room = apply(this.room, op);
        this.past.push({ op, inverse, label, at: Date.now() });
        this.future.length = 0;
        this.version++;
        return this.room;
    }

    get canUndo(): boolean {
        return this.past.length > 0;
    }

    get canRedo(): boolean {
        return this.future.length > 0;
    }

    undo(): Room {
        const e = this.past.pop();
        if (!e) return this.room;
        this.room = apply(this.room, e.inverse);
        this.future.push(e);
        this.version++;
        return this.room;
    }

    redo(): Room {
        const e = this.future.pop();
        if (!e) return this.room;
        this.room = apply(this.room, e.op);
        this.past.push(e);
        this.version++;
        return this.room;
    }

    /** replace the room from outside (a reload); the history is kept but no longer meaningful, so it is cleared */
    reset(room: Room): void {
        this.room = room;
        this.past.length = 0;
        this.future.length = 0;
        this.version++;
    }
}
