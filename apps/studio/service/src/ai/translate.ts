// Model output → the editor's own data. `submit_changes` ops name placements by object and tile (indices
// would go stale while the model thinks); here they become the editor's `Op`s (src/model/ops.ts)
// against the room as it is, applied in order to a working copy, with `target` set so the sequencer can
// re-find a placement if a collaborator shifted indices. `submit_room` becomes a schema-1 room file. Each
// problem is an issue the model gets back (rule "op", "room").

import { floorTypes } from "../../../../../packages/world-authoring/src/floors.ts";
import { libraryIndex } from "../../../../../packages/world-authoring/src/objects/library.ts";
import type { Library as CbLibrary } from "../../../../../packages/world-authoring/src/room.ts";
import type { Library } from "../../../src/model/library.ts";
import { apply, type Op } from "../../../src/model/ops.ts";
import { EMPTY_CHAIN, EXTERIOR_MAX, INTERIOR_MAX, MIN_SIZE, SAY_MAX, SLUG_RE, SPECIAL_KEY_RE, tileKey, type Placement, type Room, type Rot } from "../../../src/model/room.ts";
import { footprintTiles } from "../../../src/model/rules.ts";
import type { Issue } from "../../../../../packages/world-authoring/src/objects/dsl.ts";
import { vistaBiomes, type AiOp, type AiPlacement, type SubmitRoom } from "./tools.ts";

/** A vista seed from the slug when the model leaves it 0 (FNV-1a, 32 bits): the same request, the same scenery. */
export function seedOf(slug: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < slug.length; i++) h = Math.imul(h ^ slug.charCodeAt(i), 0x01000193);
    return (h >>> 0) || 1;
}

/** The editor's palette view of a cache-build library (the rows GET /api/library serves). */
export function editorLibrary(lib: CbLibrary): Library {
    return {
        objects: libraryIndex(lib.objects).map((e) => ({ ...e, footprint: { ...e.footprint }, shapes: [...e.shapes], rotations: [...e.rotations] })),
        floors: Object.entries(floorTypes()).map(([key, f]) => ({ key, name: f.name, rgb: f.rgb, kind: f.kind })),
        source: "packages/world-authoring/src/objects/library.ts + generated",
    };
}

export type Change = { op: "add" | "remove" | "move" | "turn" | "floor" | "special" | "narration" | "spawn"; label: string; object?: string; at?: { x: number; y: number }; to?: { x: number; y: number }; newObject?: boolean };

const toPlacement = (p: AiPlacement): Placement => {
    const out: Placement = { object: p.object, x: p.x, y: p.y, rot: (p.rot & 3) as Rot };
    if (p.shape >= 0) out.shape = p.shape;
    return out;
};

/** Where a placement is: by its anchor tile first, then any tile of its footprint. */
function findPlacement(room: Room, lib: Library, ref: { object: string; x: number; y: number }): number {
    const exact = room.placements.findIndex((p) => p.object === ref.object && p.x === ref.x && p.y === ref.y);
    if (exact >= 0) return exact;
    return room.placements.findIndex((p) => p.object === ref.object && footprintTiles(p, lib).some((t) => t.x === ref.x && t.y === ref.y));
}

export type Translated = { ops: Op[]; room: Room; changes: Change[]; issues: Issue[] };

/** Translate and apply the model's ops in order; stops collecting ops for ones that fail (each is an issue). */
export function translateOps(base: Room, aiOps: AiOp[], lib: Library, newKeys: Set<string> = new Set()): Translated {
    const names = new Map(lib.objects.map((o) => [o.key, o.name]));
    const name = (k: string) => names.get(k) ?? k;
    let room = base;
    const ops: Op[] = [];
    const changes: Change[] = [];
    const issues: Issue[] = [];
    if (aiOps.length > 80) issues.push({ rule: "op", message: `at most 80 operations (got ${aiOps.length})` });
    aiOps.forEach((a, i) => {
        const at = `ops[${i}] ${a.type}`;
        const fail = (message: string) => issues.push({ rule: "op", message, at });
        let op: Op | null = null;
        let change: Change | null = null;
        switch (a.type) {
            case "place": {
                if (!names.has(a.placement.object)) return fail(`unknown object "${a.placement.object}" (use a library key or one of newObjects)`);
                const p = toPlacement(a.placement);
                op = { type: "place", placement: p };
                change = { op: "add", label: name(p.object), object: p.object, at: { x: p.x, y: p.y }, newObject: newKeys.has(p.object) || undefined };
                break;
            }
            case "remove":
            case "move":
            case "rotate": {
                const idx = findPlacement(room, lib, a.at);
                if (idx < 0) return fail(`there is no ${a.at.object} at ${a.at.x},${a.at.y}`);
                const target = room.placements[idx];
                if (a.type === "remove") {
                    op = { type: "remove", index: idx, target };
                    change = { op: "remove", label: name(target.object), object: target.object, at: { x: target.x, y: target.y } };
                } else if (a.type === "move") {
                    op = { type: "move", index: idx, x: a.x, y: a.y, target };
                    change = { op: "move", label: name(target.object), object: target.object, at: { x: target.x, y: target.y }, to: { x: a.x, y: a.y } };
                } else {
                    op = { type: "rotate", index: idx, rot: (a.rot & 3) as Rot, target };
                    change = { op: "turn", label: name(target.object), object: target.object, at: { x: target.x, y: target.y } };
                }
                break;
            }
            case "setSpecial": {
                if (!SPECIAL_KEY_RE.test(a.key)) return fail(`special key "${a.key}" must be letters, digits, _ or -`);
                if (a.say.length > SAY_MAX) return fail(`a special's line is at most ${SAY_MAX} characters`);
                op = { type: "setSpecial", key: a.key, special: a.say ? { x: a.x, y: a.y, say: a.say } : null };
                change = { op: "special", label: a.say ? `“${a.say.slice(0, 60)}”` : `remove the line "${a.key}"`, at: { x: a.x, y: a.y } };
                break;
            }
            case "setNarration": {
                if (a.enter.length > 4) return fail("at most 4 narration lines on enter");
                op = { type: "setNarration", narration: { enter: [...a.enter], look: [...a.look] } };
                change = { op: "narration", label: "room narration" };
                break;
            }
            case "setFloor": {
                const bad = a.tiles.find((t) => !/^\d{1,2},\d{1,2}$/.test(t));
                if (bad) return fail(`tile key "${bad}" must be "x,y"`);
                if (a.floor && !lib.floors.some((f) => f.key === a.floor && f.kind === "overlay")) return fail(`"${a.floor}" is not a floor (${lib.floors.filter((f) => f.kind === "overlay").map((f) => f.key).join(", ")})`);
                op = { type: "setFloor", tiles: a.tiles.map((key) => ({ key, floor: a.floor || null })) };
                change = { op: "floor", label: `${a.floor || "default"} floor on ${a.tiles.length} tile${a.tiles.length === 1 ? "" : "s"}` };
                break;
            }
            case "setSpawn": {
                op = { type: "setSpawn", spawn: { x: a.x, y: a.y, facing: a.facing } };
                change = { op: "spawn", label: "arrival point", at: { x: a.x, y: a.y } };
                break;
            }
            default:
                return fail(`unknown op type "${(a as { type: string }).type}"`);
        }
        try {
            room = apply(room, op);
        } catch (e) {
            return fail((e as Error).message);
        }
        ops.push(op);
        changes.push(change);
    });
    return { ops, room, changes, issues };
}

const FACING = new Set(["north", "east", "south", "west"]);

/** `submit_room` → a schema-1 room file (status draft, chain empty, no region: check allocates it). */
export function roomFromDraft(d: SubmitRoom, lib: Library, taken: Set<string>): { room: Room | null; issues: Issue[]; changes: Change[] } {
    const issues: Issue[] = [];
    const fail = (message: string, at?: string) => issues.push(at ? { rule: "room", message, at } : { rule: "room", message });
    if (!SLUG_RE.test(d.slug) || d.slug.length < 2) fail(`slug "${d.slug}" must be lowercase letters, digits and dashes`);
    if (taken.has(d.slug)) fail(`a room "${d.slug}" exists; choose another slug`);
    if (!d.name.trim() || d.name.length > 40) fail("name must be 1..40 characters");
    // ADR 0016: sized to the request; 48 a side without a vista, 64 with one
    const vista = d.vista ?? null;
    const cap = vista ? EXTERIOR_MAX : INTERIOR_MAX;
    if (!(Number.isInteger(d.size.w) && Number.isInteger(d.size.h) && d.size.w >= MIN_SIZE && d.size.h >= MIN_SIZE && d.size.w <= cap && d.size.h <= cap))
        fail(`size ${d.size.w}x${d.size.h} must be ${MIN_SIZE}..${cap} a side${vista ? "" : " (a room without a vista is at most 48; an outdoor room with a vista may be 64)"}`);
    const biomes = vistaBiomes();
    if (vista) for (const [side, b] of Object.entries(vista.sides)) if (!biomes.includes(b)) fail(`vista.sides.${side}: "${b}" is not a biome (${biomes.join(", ")})`);
    if (d.placements.length > 400) fail("at most 400 placements");
    if (d.newObjects.length > 4) fail("at most 4 new objects");
    if (!FACING.has(d.spawn.facing)) fail("spawn facing must be north/east/south/west");
    const keys = new Set(lib.objects.map((o) => o.key));
    d.placements.forEach((p, i) => {
        if (!keys.has(p.object)) fail(`unknown object "${p.object}"`, `placements[${i}]`);
    });
    const tiles: Record<string, string> = {};
    for (const t of d.floorTiles) {
        if (!/^\d{1,2},\d{1,2}$/.test(t.tile)) fail(`floor tile "${t.tile}" must be "x,y"`);
        else tiles[t.tile] = t.floor;
    }
    const specials: Room["specials"] = {};
    for (const s of d.specials) {
        if (!SPECIAL_KEY_RE.test(s.key)) fail(`special key "${s.key}" must be letters, digits, _ or -`);
        else if (!s.say.trim() || s.say.length > 200) fail(`special "${s.key}" needs a line of 1..200 characters`);
        else specials[s.key] = { x: s.x, y: s.y, say: s.say };
    }
    if (issues.length) return { room: null, issues, changes: [] };
    const room: Room = {
        schema: 1,
        slug: d.slug,
        name: d.name.trim(),
        size: { w: d.size.w, h: d.size.h },
        floor: Object.keys(tiles).length ? { default: d.floorDefault, tiles } : { default: d.floorDefault },
        shell: d.shell,
        placements: d.placements.map(toPlacement),
        spawn: { ...d.spawn },
        specials,
        narration: { enter: [...d.narration.enter], look: [...d.narration.look] },
        exits: d.exits.map((e) => ({ name: e.name, x: e.x, y: e.y, facing: e.facing, to: e.to })),
        status: "draft",
        chain: { ...EMPTY_CHAIN },
        notes: "",
    };
    // an exterior room: open boundary, outdoor, the vista with a seed (the slug's when the model gave none)
    if (vista) {
        room.boundary = "none";
        room.outdoor = {};
        room.vista = { seed: vista.seed > 0 ? vista.seed >>> 0 : seedOf(room.slug), sides: { north: vista.sides.north, east: vista.sides.east, south: vista.sides.south, west: vista.sides.west } };
    }
    const names = new Map(lib.objects.map((o) => [o.key, o.name]));
    const counts = new Map<string, number>();
    for (const p of room.placements) counts.set(p.object, (counts.get(p.object) ?? 0) + 1);
    const newKeys = new Set(d.newObjects.map((o) => o.key));
    const changes: Change[] = [...counts].map(([k, n]) => ({ op: "add", label: `${n > 1 ? `${n} × ` : ""}${names.get(k) ?? k}`, object: k, newObject: newKeys.has(k) || undefined }));
    return { room, issues, changes };
}

/** The ops that turn a fresh `newRoom(slug, name, w, h, floor, shell)` into `room` (Accept of a new room: one batch). */
export function opsForNewRoom(room: Room): Op[] {
    const ops: Op[] = [];
    if (room.boundary !== undefined) ops.push({ type: "setBoundary", boundary: room.boundary, shellSides: room.shellSides ? [...room.shellSides] : null });
    if (room.outdoor) ops.push({ type: "setOutdoor", outdoor: { ...room.outdoor } });
    if (room.vista) ops.push({ type: "setVista", vista: { ...room.vista, sides: { ...room.vista.sides } } });
    for (const p of room.placements) ops.push({ type: "place", placement: { ...p } });
    const tiles = Object.entries(room.floor.tiles ?? {});
    if (tiles.length) ops.push({ type: "setFloor", tiles: tiles.map(([key, floor]) => ({ key, floor })) });
    ops.push({ type: "setSpawn", spawn: { ...room.spawn } });
    for (const [key, s] of Object.entries(room.specials)) ops.push({ type: "setSpecial", key, special: { ...s } });
    ops.push({ type: "setNarration", narration: { enter: [...room.narration.enter], look: [...room.narration.look] } });
    for (const e of room.exits) ops.push({ type: "addExit", exit: { ...e } });
    return ops;
}

/** A plan of the room for the model: one character per tile, north up. */
export function asciiPlan(room: Room, lib: Library): string {
    const solid = new Set<string>();
    const objs = new Map(lib.objects.map((o) => [o.key, o]));
    for (const p of room.placements) {
        const o = objs.get(p.object);
        if (!o || !o.solid || (p.shape ?? o.shapes[0]) !== 10) continue;
        for (const t of footprintTiles(p, lib)) solid.add(tileKey(t.x, t.y));
    }
    const rows: string[] = [];
    for (let y = room.size.h - 1; y >= 0; y--) {
        let row = `${String(y).padStart(2)} `;
        for (let x = 0; x < room.size.w; x++) {
            const k = tileKey(x, y);
            row += room.spawn.x === x && room.spawn.y === y ? "S" : solid.has(k) ? "#" : x === 0 || y === 0 || x === room.size.w - 1 || y === room.size.h - 1 ? "+" : ".";
        }
        rows.push(row);
    }
    const ruler = "   " + Array.from({ length: room.size.w }, (_, x) => String(x % 10)).join("");
    return [...rows, ruler].join("\n");
}
