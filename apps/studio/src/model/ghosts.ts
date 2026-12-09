// The ghost layer's model (spec §7.1 "tracing paper"): what a Describe it proposal would do to the room,
// as things to draw, worked out by walking the proposal's ops over the current room in order (indices
// shift as ops apply, exactly as Accept will apply them). Also the conversions that let a generated
// object (a proposal's or an accepted one) stand in the library like a hand-made one.

import type { GeneratedRow, ProposalObject } from "../ai/client.ts";
import type { LibraryMeshEntry } from "../render/meshes.ts";
import { Shape, type Library, type LibraryObject } from "./library.ts";
import { apply, type Op } from "./ops.ts";
import { footprintTiles } from "./rules.ts";
import { parseTileKey, type Placement, type Room } from "./room.ts";

export type GhostKind = "add" | "remove" | "move" | "turn" | "floor" | "spawn" | "special";
export type Ghost = {
    kind: GhostKind;
    /** the placement as it would be (add, move, turn), or the one that would go (remove) */
    placement?: Placement;
    /** where a moved or turned placement is now */
    from?: Placement;
    /** the tiles it concerns (footprint, painted tiles, the arrival tile, a special's tiles) */
    tiles: Array<{ x: number; y: number }>;
};

function flatten(ops: Op[]): Op[] {
    return ops.flatMap((o) => (o.type === "batch" ? flatten(o.ops) : [o]));
}

/** The ghosts of `ops` applied to `room` (ops that no longer apply are skipped, as a stale proposal's would be). */
export function ghostsOf(room: Room, lib: Library, ops: Op[]): Ghost[] {
    const out: Ghost[] = [];
    let cur = room;
    for (const op of flatten(ops)) {
        try {
            switch (op.type) {
                case "place":
                case "insert":
                    out.push({ kind: "add", placement: op.placement, tiles: footprintTiles(op.placement, lib) });
                    break;
                case "remove": {
                    const p = cur.placements[op.index];
                    if (p) out.push({ kind: "remove", placement: p, tiles: footprintTiles(p, lib) });
                    break;
                }
                case "move": {
                    const p = cur.placements[op.index];
                    if (p) {
                        const to = { ...p, x: op.x, y: op.y };
                        out.push({ kind: "move", placement: to, from: p, tiles: footprintTiles(to, lib) });
                    }
                    break;
                }
                case "rotate": {
                    const p = cur.placements[op.index];
                    if (p) {
                        const to = { ...p, rot: op.rot };
                        out.push({ kind: "turn", placement: to, from: p, tiles: footprintTiles(to, lib) });
                    }
                    break;
                }
                case "setFloor":
                    out.push({ kind: "floor", tiles: op.tiles.map((t) => parseTileKey(t.key)) });
                    break;
                case "setSpawn":
                    out.push({ kind: "spawn", tiles: [{ x: op.spawn.x, y: op.spawn.y }] });
                    break;
                case "setSpecial":
                    if (op.special) out.push({ kind: "special", tiles: [{ x: op.special.x, y: op.special.y }, ...(op.special.tiles ?? [])] });
                    break;
                default:
                    break;
            }
            cur = apply(cur, op);
        } catch {
            /* no longer applies: Accept would say the proposal is stale */
        }
    }
    return out;
}

/** Every placement of a whole proposed room, as ghosts (the new-room flow). */
export function ghostsOfRoom(room: Room, lib: Library): Ghost[] {
    return room.placements.map((p) => ({ kind: "add" as const, placement: p, tiles: footprintTiles(p, lib) }));
}

/** Whether a ghost covers the tile a change row points at (hovering a row highlights its ghost). */
export const ghostAt = (g: Ghost, at: { x: number; y: number } | null | undefined): boolean => !!at && g.tiles.some((t) => t.x === at.x && t.y === at.y);

const shapesFor = (placement: string | undefined): number[] => (placement === "wall" ? [Shape.WALL] : placement === "wallDecoration" ? [Shape.WALL_DECORATION_INSIDE] : [Shape.NORMAL]);

/** A generated object's library row (what rules and the panel read). */
export function libraryRowOf(o: ProposalObject | GeneratedRow, set?: string): LibraryObject {
    const placement = "placement" in o ? o.placement : undefined;
    const shapes = "shapes" in o && Array.isArray(o.shapes) && o.shapes.length ? o.shapes : shapesFor(placement);
    const style = "spec" in o ? o.spec?.style : "set" in o ? o.set : undefined;
    return {
        key: o.key,
        name: o.name,
        category: o.category,
        footprint: o.footprint,
        shapes,
        rotations: [0, 1, 2, 3],
        solid: o.solid,
        budget: o.budget,
        triangles: o.triangles,
        set: style ?? set,
        generated: true,
    };
}

/** A generated object's mesh entry (what the stage and the turntables draw). `key` may be overridden so three
 * variants of one object can turn side by side without sharing a cached model. */
export function meshEntryOf(o: ProposalObject | GeneratedRow, key: string = o.key): LibraryMeshEntry {
    const placement = "placement" in o ? o.placement : undefined;
    return {
        key,
        name: o.name,
        category: o.category,
        footprint: o.footprint,
        shapes: "shapes" in o && Array.isArray(o.shapes) && o.shapes.length ? o.shapes : shapesFor(placement),
        solid: o.solid,
        budget: o.budget,
        triangles: o.triangles,
        mesh: o.mesh,
        ambient: o.ambient,
        contrast: o.contrast,
        generated: true,
    };
}

/** The library with `extra` rows appended (a key the library already has is left as it is). */
export function withObjects(lib: Library, extra: LibraryObject[]): Library {
    if (!extra.length) return lib;
    const have = new Set(lib.objects.map((o) => o.key));
    const add = extra.filter((o) => !have.has(o.key));
    return add.length ? { ...lib, objects: [...lib.objects, ...add] } : lib;
}
