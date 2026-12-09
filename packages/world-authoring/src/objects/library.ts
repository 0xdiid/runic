// The object library (docs/mvd/ROOM-BUILDER-SPEC.md §2): original low-poly models generated from
// primitives in the OSRS look described in docs/assets/STYLE.md. Each object is a loc definition plus one
// model (two for walls: a
// straight and a corner model). Measurements in 1/128 tile; y negative is up; a 1x1 footprint spans
// -64..64. `libraryIndex()` is the palette the room builder shows; ids in the cache follow the order of
// `libraryObjects()` (loc/model FIRST_LOC_ID + index), so append new objects at the end and never
// reorder: a room bundle's loc file names these ids.
//
// Construction rules (checked by overlap.ts): no two faces share a plane where they overlap, and no two primitive
// volumes interpenetrate. Parts butt against each other with the hidden face omitted; decals (screens,
// drawers, letters) are cells of the face they sit on (MeshBuilder.panel); anything resting on a
// surface omits its bottom.
//
// Walls (drywall, partitions, glass, windows, doors) sit INSIDE their tile on its west edge for
// rotation 0 (x from -64 inward), so a junction never reaches into the neighbouring tile. The corner model
// is mitred at its -z end (z = x), so the two halves the client draws for a corner (SceneBuilder.addLoc
// WALL_CORNER: the model mirrored, and the model a quarter turn on) meet on the diagonal. Wall
// decorations (clock, whiteboard, sign, lights) are modelled from the wall's inner face (x = -52) and the
// client moves them `decorDisplacement` of the WALL loc on the tile (SceneBuilder.ts:1132), set to 1.

import { generatedObjects } from "./dsl.ts";
import { gameObjects, inGameOrder } from "./game.ts";
import { MeshBuilder, type FaceStyle, type Inset, type V3 } from "./mesh.ts";
import { N, P } from "./palette.ts";
import { Shape } from "../loc.ts";
import type { ObjectFx } from "../fx.ts";
import type { Mesh } from "../model.ts";
import { STOREY, TALL_BUDGET, TALL_MAX, type ObjectCategory } from "../room-model.ts";

type Volumes = Array<{ label: string; min: [number, number, number]; max: [number, number, number] }>;

export { OBJECT_CATEGORIES, STOREY, TALL_BUDGET, TALL_MAX, type ObjectCategory } from "../room-model.ts";

export type LibraryObject = {
    key: string;
    /**
     * DSL objects with a wobble: the authored (pre-wobble) meshes, which the overlap rules check (dsl.ts interpret;
     * non-enumerable, never serialised or bundled)
     */
    authored?: { mesh: Mesh; cornerMesh?: Mesh };
    /** palette grouping in the editor */
    category: ObjectCategory;
    /** the name the client shows on hover/right-click */
    name: string;
    mesh: Mesh;
    /** the primitive volumes it was built from (overlap checker) */
    volumes?: Volumes;
    /** the model for shape 2 (WALL_CORNER) when it differs */
    cornerMesh?: Mesh;
    cornerVolumes?: Volumes;
    /** LocModelType values the loc offers */
    shapes: number[];
    sizeX?: number;
    sizeY?: number;
    /** default true: a NORMAL object owns its tiles (no second solid object on them); see `walkable` */
    solid?: boolean;
    /**
     * whether the walk passes it: default `!solid`. false blocks its footprint (NORMAL) or closes its edge
     * (walls); true is a walk-through decoration (flowers, a low hedge) or an open edge. A placement can
     * override both (`solid` / `walkable` in room.json).
     */
    walkable?: boolean;
    /** a roof: built on level 1, a storey up, so the client hides it while the player stands on a roofed tile under it (room.json `outdoor.roofed`) */
    roof?: boolean;
    /**
     * the height the model may reach, in model units (y up to -maxHeight): default one storey (STOREY,
     * 240), at most TALL_MAX. Over a storey (trees) the triangle budget is at most TALL_BUDGET.
     */
    maxHeight?: number;
    /** 0 = never highlighted/clickable, 1 = clickable; default lets the client infer */
    interactive?: number;
    actions?: string[];
    ambient?: number;
    contrast?: number;
    decorDisplacement?: number;
    /** renderer VFX hints, see ObjectFx */
    fx?: ObjectFx;
    /** triangle budget this object must stay within (STYLE.md class budgets) */
    budget: number;
    /** one line for PROVENANCE.md / the report */
    note: string;
    /** the set the editors filter by: "office" (the prologue), "adventure" (the outdoor kit), or a game's own */
    set?: string;
};

/** Default indoor lighting: more ambient and less directional contrast than outdoor stock locs. */
const OFFICE_LIGHT = { ambient: 30, contrast: 500 };
/** Drywall thickness inside the tile (west edge) and the inner skirting band. */
const W0 = -64;
const W1 = -52;
const SKIRT = -49;
/** The height cap of an object (its `maxHeight`, else one storey). */
export const heightCap = (o: Pick<LibraryObject, "maxHeight">): number => o.maxHeight ?? STOREY;
/** Outdoor lighting: less ambient and more directional contrast than the office (stock outdoor locs are lit so). */
const OUTDOOR_LIGHT = { ambient: 20, contrast: 700 };
/** Offset of a wall decoration from its wall loc (opcode 28 on every wall-shaped loc). */
const WALL_DECOR = { decorDisplacement: 1 };

const flat = (color: number, extra: Partial<FaceStyle> = {}): FaceStyle => ({ color, flat: true, ...extra });
const s = (color: number, extra: Partial<FaceStyle> = {}): FaceStyle => ({ color, ...extra });
const rect = (u0: number, u1: number, v0: number, v1: number, style: FaceStyle): Inset => ({ u0, u1, v0, v1, style });

function built(m: MeshBuilder): { mesh: Mesh; volumes: Volumes } {
    return { mesh: m.build(), volumes: m.volumes };
}

function withCorner(make: (m: MeshBuilder, miter: boolean) => void): { mesh: Mesh; volumes: Volumes; cornerMesh: Mesh; cornerVolumes: Volumes } {
    const a = new MeshBuilder();
    make(a, false);
    const b = new MeshBuilder();
    make(b, true);
    return { mesh: a.build(), volumes: a.volumes, cornerMesh: b.build(), cornerVolumes: b.volumes };
}

// ---------------------------------------------------------------- walls

function drywall(): LibraryObject {
    const g = withCorner((m, miter) => {
        // the corner's +z end is capped: at a T junction it is the free end of a stub
        m.wallPrism(W0, W1, -STOREY, 0, 64, miter, { side: s(P.drywall), top: s(P.drywallEdge) }, { capEnd: miter });
        m.wallPrism(W1, SKIRT, -14, 0, 64, miter, { side: s(P.skirting) }, { skip: ["nx"], capEnd: miter });
    });
    return { key: "drywall", category: "wall", name: "Wall", ...g, shapes: [Shape.WALL, Shape.WALL_CORNER], interactive: 0, ...OFFICE_LIGHT, ...WALL_DECOR, budget: 40, note: "drywall segment with skirting; straight and mitred corner models" };
}

function partition(): LibraryObject {
    const g = withCorner((m, miter) => {
        const end = 63; // straight pieces stop 1 short of the tile edge: a 2-unit joint, never a shared cap
        const zs = miter ? undefined : -63;
        const piece = (x0: number, x1: number, yt: number, yb: number, st: FaceStyle | { side: FaceStyle; top?: FaceStyle }, skip: Array<"top" | "px" | "nx" | "bottom"> = []) => {
            const style = "color" in st ? { side: st } : st;
            if (miter) m.wallPrism(x0, x1, yt, yb, end, true, style, { skip, capEnd: true });
            else m.box(x0, x1, yt, yb, zs!, end, { side: style.side, top: style.top ?? style.side, bottom: style.side }, { skip: skip.map((k) => (k === "px" || k === "nx" || k === "top" || k === "bottom" ? k : k)) });
        };
        piece(-63, -57, -134, -6, s(P.fabric), ["top", "bottom"]); // fabric between the rails
        piece(W0, -56, -140, -134, { side: s(P.chrome), top: s(P.chrome) }); // top rail
        piece(W0, -56, -6, 0, s(P.chromeDark)); // foot rail
    });
    return { key: "partition", category: "wall", name: "Cubicle partition", ...g, shapes: [Shape.WALL, Shape.WALL_CORNER], interactive: 0, ...OFFICE_LIGHT, ...WALL_DECOR, budget: 60, note: "grey fabric panel between chrome rails, chest high; straight and mitred corner models" };
}

function glassWall(): LibraryObject {
    const g = withCorner((m, miter) => {
        const glass = s(P.glass, { alpha: 150 });
        // a post at each end of a straight panel (its 2-unit joint to the next panel reads as a mullion);
        // the corner's mitred end has none, its rails meet the other half's on the diagonal
        if (!miter) m.box(W0, -58, -STOREY, 0, -63, -57, s(P.chrome));
        m.box(W0, -58, -STOREY, 0, 57, 63, s(P.chrome));
        if (miter) {
            m.wallPrism(W0, -58, -STOREY, -232, 57, true, { side: s(P.chrome) });
            m.wallPrism(W0, -58, -10, 0, 57, true, { side: s(P.chromeDark) });
            m.quad2([-61, -232, -61], [-61, -232, 57], [-61, -10, 57], [-61, -10, -61], glass);
        } else {
            m.box(W0, -58, -STOREY, -232, -57, 57, s(P.chrome), { skip: ["nz", "pz"] });
            m.box(W0, -58, -10, 0, -57, 57, s(P.chromeDark), { skip: ["nz", "pz"] });
            m.quad2([-61, -232, -57], [-61, -232, 57], [-61, -10, 57], [-61, -10, -57], glass);
        }
    });
    return { key: "glassWall", category: "wall", name: "Glass wall", ...g, shapes: [Shape.WALL, Shape.WALL_CORNER], interactive: 0, ambient: 40, contrast: 500, ...WALL_DECOR, budget: 60, note: "floor-to-ceiling glass panel in a chrome frame; straight and mitred corner models" };
}

function glassDoor(): LibraryObject {
    const m = new MeshBuilder();
    const glass = s(P.glass, { alpha: 150 });
    m.box(W0, -58, -STOREY, 0, -63, -56, s(P.chrome)); // posts
    m.box(W0, -58, -STOREY, 0, 56, 63, s(P.chrome));
    m.box(W0, -58, -STOREY, -228, -56, 56, s(P.chrome), { skip: ["nz", "pz"] }); // head rail between them
    // the leaf stands open at 90 degrees, hinged by the south post, swung into the room (+x)
    const z0 = -55, z1 = -49, x0 = -57, x1 = 44;
    m.box(x0, x1, -226, -220, z0, z1, s(P.chrome)); // top rail
    m.box(x0, x1, -8, 0, z0, z1, s(P.chromeDark)); // bottom rail
    m.box(x1 - 6, x1, -220, -8, z0, z1, s(P.chrome), { skip: ["top", "bottom"] }); // far stile
    m.quad2([x0, -220, -52], [x1 - 6, -220, -52], [x1 - 6, -8, -52], [x0, -8, -52], glass);
    m.box(x1 - 16, x1 - 10, -120, -90, z1, z1 + 6, s(P.chrome)); // handle
    return { key: "glassDoor", category: "wall", name: "Glass door", ...built(m), shapes: [Shape.WALL], solid: false, interactive: 1, actions: ["Look at"], ambient: 40, contrast: 500, ...WALL_DECOR, budget: 120, note: "open glass door in a chrome frame (walkable)" };
}

function windowBlinds(): LibraryObject {
    const m = new MeshBuilder();
    const sill = -92, head = -214;
    m.wallPrism(W0, W1, sill, 0, 64, false, { side: s(P.drywall) }, { skip: ["top"] }); // wall below (the sill covers its top)
    m.wallPrism(W1, SKIRT, -14, 0, 64, false, { side: s(P.skirting) }, { skip: ["nx"] });
    m.box(-66, SKIRT, sill - 6, sill, -64, 64, { side: s(P.frameWhite) }, { skip: ["bottom", "nz", "pz"] }); // sill board
    m.wallPrism(W0, W1, -STOREY, head, 64, false, { side: s(P.drywall), top: s(P.drywallEdge) }); // wall above
    m.box(W0, W1, head, sill - 6, -64, -58, s(P.frameWhite), { skip: ["top", "bottom", "nz"] }); // jambs
    m.box(W0, W1, head, sill - 6, 58, 64, s(P.frameWhite), { skip: ["top", "bottom", "pz"] });
    m.quad2([-58, head, -58], [-58, head, 58], [-58, sill - 6, 58], [-58, sill - 6, -58], s(P.glassDusk, { alpha: 40 })); // dusk outside
    // blinds: tilted slats in the opening, room side of the glass
    for (let i = 0; i < 6; i++) {
        const y = head + 6 + i * 19;
        m.quad([-55, y, -56], [-55, y, 56], [-54, y + 12, 56], [-54, y + 12, -56], [1, 0, 0], flat(P.blind), false);
    }
    return { key: "window", category: "wall", name: "Window", ...built(m), shapes: [Shape.WALL], interactive: 1, actions: ["Look through"], ambient: 40, contrast: 500, ...WALL_DECOR, budget: 120, note: "window in the north wall with half-closed blinds; dusk behind the glass" };
}

function exitDoor(): LibraryObject {
    const m = new MeshBuilder();
    m.box(W0, W1, -236, 0, -63, 63, { side: s(P.greyMetal), top: s(P.greyMetalDark) }, {
        insets: { px: [rect(-30, 30, -200, -150, flat(P.screenDark)), rect(-63, 63, -40, 0, s(P.chromeDark))] }, // porthole, kick plate
    });
    m.box(W1, W1 + 6, -110, -102, -50, 50, s(P.chrome), { skip: ["nx"] }); // push bar
    return { key: "exitDoor", category: "wall", name: "Door", ...built(m), shapes: [Shape.WALL], interactive: 1, actions: ["Open"], ...OFFICE_LIGHT, ...WALL_DECOR, budget: 60, note: "one leaf of the EXIT double door: grey steel, push bar, porthole, kick plate" };
}

// ---------------------------------------------------------------- wall decorations (modelled from x = W1)

/** Block letters as flat quads one unit proud of a face in the x plane (never in its plane), facing +x. */
function letters(m: MeshBuilder, x: number, yTop: number, yBottom: number, word: string, z0: number, cellW: number, color: number): void {
    const t = 3;
    const h = yBottom - yTop;
    const q = (za: number, zb: number, ya: number, yb: number) => m.quad([x, ya, za], [x, ya, zb], [x, yb, zb], [x, yb, za], [1, 0, 0], flat(color), false);
    for (let i = 0; i < word.length; i++) {
        const a = z0 + i * cellW + 2, b = z0 + (i + 1) * cellW - 2;
        const mid = (a + b) / 2;
        switch (word[i]) {
            case "E":
                // the spine and three bars, cut so no two quads overlap
                q(a, a + t, yTop, yBottom); q(a + t, b, yTop, yTop + t); q(a + t, b - 2, yTop + h / 2 - 1, yTop + h / 2 + 2); q(a + t, b, yBottom - t, yBottom);
                break;
            case "X":
                m.quad([x, yTop, a], [x, yTop, a + t], [x, yBottom, b], [x, yBottom, b - t], [1, 0, 0], flat(color), false);
                m.quad([x + 1, yTop, b - t], [x + 1, yTop, b], [x + 1, yBottom, a + t], [x + 1, yBottom, a], [1, 0, 0], flat(color), false); // crosses the first stroke: one unit further out
                break;
            case "I":
                q(mid - t / 2, mid + t / 2, yTop, yBottom);
                break;
            case "T":
                q(a, b, yTop, yTop + t); q(mid - t / 2, mid + t / 2, yTop + t, yBottom);
                break;
        }
    }
}

function exitSign(): LibraryObject {
    const m = new MeshBuilder();
    m.box(W1, W1 + 5, -232, -204, -40, 40, s(P.exitGreen), { skip: ["nx"] });
    letters(m, W1 + 6, -228, -208, "EXIT", -36, 18, P.exitWhite);
    return { key: "exitSign", category: "wall-decoration", name: "Exit sign", ...built(m), shapes: [Shape.WALL_DECORATION_INSIDE], interactive: 0, ambient: 60, contrast: 500, budget: 80, note: "green plate with white block letters, over the EXIT door" };
}

function clock(): LibraryObject {
    const m = new MeshBuilder();
    const cy = -190, cz = 0, r = 20, n = 12;
    const fx = W1 + 5;
    const ring = (x: number, rr: number): V3[] => Array.from({ length: n }, (_, i) => [x, cy - rr * Math.cos((i / n) * Math.PI * 2), cz + rr * Math.sin((i / n) * Math.PI * 2)]);
    const face = ring(fx, r - 3), rimFront = ring(fx, r), rimBack = ring(W1, r);
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        m.tri([fx, cy, cz], face[i], face[j], [1, 0, 0], flat(P.clockFace), false);
        m.quad(face[i], face[j], rimFront[j], rimFront[i], [1, 0, 0], flat(P.clockRim), false);
        const a = ((i + 0.5) / n) * Math.PI * 2;
        m.quad(rimFront[i], rimBack[i], rimBack[j], rimFront[j], [0, -Math.cos(a), Math.sin(a)], s(P.clockRim));
    }
    // hands at 8:59, one unit proud of the face (12 is up, 3 is +z)
    const hand = (len: number, w: number, angle: number, color: number, lift: number) => {
        const dy = -Math.cos(angle), dz = Math.sin(angle);
        const px = -dz, pz = dy;
        const x = fx + lift;
        m.quad([x, cy - w * px, cz - w * pz], [x, cy + w * px, cz + w * pz], [x, cy + len * dy + w * px, cz + len * dz + w * pz], [x, cy + len * dy - w * px, cz + len * dz - w * pz], [1, 0, 0], flat(color), false);
    };
    hand(11, 2, ((8 + 59 / 60) / 12) * Math.PI * 2, P.clockRim, 1);
    hand(16, 1.5, (59 / 60) * Math.PI * 2, P.clockRim, 2); // the minute hand over the hour hand
    return { key: "clock", category: "wall-decoration", name: "Clock", ...built(m), shapes: [Shape.WALL_DECORATION_INSIDE], interactive: 1, actions: ["Look at"], ambient: 40, contrast: 500, budget: 80, note: "wall clock stopped at 8:59" };
}

function whiteboard(): LibraryObject {
    const m = new MeshBuilder();
    const bx = W1 + 5;
    m.box(W1, bx, -214, -120, -58, 58, { side: s(P.housing), px: flat(P.whiteboard) }, {
        skip: ["nx", "bottom"],
        insets: {
            px: [
                rect(-48, 10, -200, -196, flat(P.markerBlue)),
                rect(-48, 30, -186, -182, flat(P.markerBlue)),
                rect(-48, -10, -172, -168, flat(P.markerBlue)),
                rect(24, 28, -200, -150, flat(P.markerRed)),
                rect(24, 50, -152, -148, flat(P.markerRed)),
            ],
        },
    });
    m.box(W1, bx + 7, -120, -116, -40, 40, s(P.housing), { skip: ["nx"] }); // tray
    return { key: "whiteboard", category: "wall-decoration", name: "Whiteboard", ...built(m), shapes: [Shape.WALL_DECORATION_INSIDE], interactive: 1, actions: ["Look at"], ambient: 40, contrast: 500, budget: 100, note: "whiteboard with a half-erased plan on it" };
}

function lightPanel(): LibraryObject {
    const m = new MeshBuilder();
    m.box(W1, W1 + 12, -234, -224, -56, 56, s(P.housing), { skip: ["nx"] });
    m.box(W1 + 2, W1 + 12, -224, -218, -54, 54, s(P.tube), { skip: ["top", "nx"] });
    return { key: "light", category: "wall-decoration", name: "Light", ...built(m), shapes: [Shape.WALL_DECORATION_INSIDE], interactive: 0, ambient: 70, contrast: 500, budget: 40, note: "fluorescent strip along the wall top" };
}

// ---------------------------------------------------------------- desk-top items

/** CRT monitor standing on a surface at yBase, screen facing -z, centred on (cx, cz). */
function crt(m: MeshBuilder, cx: number, yBase: number, cz: number): void {
    const front = cz - 13;
    m.box(cx - 12, cx + 12, yBase - 3, yBase, cz - 8, cz + 8, s(P.beigeShadow), { skip: ["top", "bottom"] }); // foot
    m.box(cx - 18, cx + 18, yBase - 39, yBase - 3, front, cz + 13, { side: s(P.beigePlastic), top: s(P.beigePlastic), bottom: s(P.beigeShadow) }, {
        insets: { nz: [rect(cx - 14, cx + 14, yBase - 35, yBase - 9, flat(P.screenDark)), rect(cx - 11, cx + 11, yBase - 32, yBase - 12, flat(P.screenBlue))] },
    });
    m.box(cx - 12, cx + 12, yBase - 33, yBase - 9, cz + 13, cz + 24, s(P.beigeShadow), { skip: ["nz"] }); // tube at the back
}

function keyboard(m: MeshBuilder, cx: number, yBase: number, cz: number): void {
    m.box(cx - 22, cx + 22, yBase - 4, yBase, cz - 7, cz + 7, { top: flat(P.keys), side: s(P.keyboard) }, { skip: ["bottom"] });
}

function deskPhone(m: MeshBuilder, cx: number, yBase: number, cz: number): void {
    m.box(cx - 11, cx + 11, yBase - 6, yBase, cz - 7, cz + 7, { top: flat(P.phoneKeys), side: s(P.phone) }, { skip: ["bottom"] });
    m.box(cx - 10, cx - 4, yBase - 12, yBase - 6, cz - 7, cz + 7, s(P.phone), { skip: ["bottom"] }); // handset on the base
}

// ---------------------------------------------------------------- furniture

function desk(): LibraryObject {
    const m = new MeshBuilder();
    // against the back (+z) of its tile, clear of a wall on the tile's edges (walls fill |x|, z > 52)
    m.box(-50, 50, -92, -84, -10, 50, { top: s(P.laminate), side: s(P.laminateEdge), bottom: s(P.laminateSide) });
    m.box(-48, -40, -84, 0, -6, 46, s(P.laminateSide), { skip: ["top"] });
    m.box(40, 48, -84, 0, -6, 46, s(P.laminateSide), { skip: ["top"] });
    m.box(-40, 40, -84, -10, 42, 46, s(P.laminateSide), { skip: ["top", "px", "nx"] }); // modesty panel
    crt(m, -6, -92, 30);
    keyboard(m, -6, -92, 2);
    deskPhone(m, 32, -92, 32);
    return { key: "desk", category: "furniture", name: "Desk", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 160, note: "beige laminate desk with CRT monitor, keyboard and phone" };
}

function paperStack(): LibraryObject {
    const m = new MeshBuilder();
    const st = { top: s(P.paper), side: s(P.paperEdge) };
    // left of the monitor on the desk it shares a tile with (same rotation as that desk)
    m.box(-48, -30, -98, -92, 14, 44, st, { skip: ["bottom"] });
    m.box(-46, -28, -104, -98, 12, 42, st, { skip: ["bottom"] });
    m.box(-49, -31, -109, -104, 16, 46, st, { skip: ["bottom"] });
    m.box(-47, -32, -112, -109, 15, 40, st, { skip: ["bottom"] });
    return { key: "papers", category: "furniture", name: "Unfiled stack", ...built(m), shapes: [Shape.NORMAL], solid: false, interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 60, note: "the stack of unfiled paper on your desk (shares the desk's tile)" };
}

function swivelChair(): LibraryObject {
    const m = new MeshBuilder();
    m.bevelBox(-22, 22, -66, -56, -22, 22, 3, { top: s(P.blackSoft), side: s(P.black), bottom: s(P.black) });
    m.bevelBox(-20, 20, -122, -66, 14, 22, 3, { top: s(P.blackSoft), side: s(P.black) }, true); // back, standing on the seat
    for (const sx of [-1, 1]) {
        m.box(sx * 22, sx * 26, -84, -78, -12, 12, s(P.black)); // armrest
        m.box(sx * 23, sx * 25, -78, -60, -2, 2, s(P.chromeDark), { skip: ["top"] }); // its post, beside the seat
    }
    m.cylinder(0, 0, -56, -10, 4, 6, { side: s(P.chromeDark) });
    // star base: one bar across, two half bars butting it, casters under the ends
    m.box(-28, 28, -10, -4, -3, 3, s(P.black));
    m.box(-3, 3, -10, -4, 3, 28, s(P.black), { skip: ["nz"] });
    m.box(-3, 3, -10, -4, -28, -3, s(P.black), { skip: ["pz"] });
    for (const [x, z] of [[-25, 0], [25, 0], [0, -25], [0, 25]] as const) m.box(x - 3, x + 3, -4, 0, z - 3, z + 3, s(P.chromeDark), { skip: ["top"] });
    return { key: "swivelChair", category: "furniture", name: "Swivel chair", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 200, note: "black swivel chair on a chrome post and star base" };
}

function guestChair(): LibraryObject {
    const m = new MeshBuilder();
    m.box(-22, 22, -62, -54, -22, 22, { top: s(P.guestFabric), side: s(P.guestFabric), bottom: s(P.black) });
    m.box(-22, 22, -116, -62, 16, 22, s(P.guestFabric), { skip: ["bottom"] });
    for (const [x, z] of [[-18, -18], [18, -18], [-18, 18], [18, 18]] as const) m.box(x - 2, x + 2, -54, 0, z - 2, z + 2, s(P.black), { skip: ["top"] });
    return { key: "guestChair", category: "furniture", name: "Chair", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 100, note: "blue upholstered guest chair with black legs" };
}

function managerDesk(): LibraryObject {
    const m = new MeshBuilder();
    m.box(-124, 124, -96, -88, -40, 40, { top: s(P.woodTop), side: s(P.woodDark), bottom: s(P.wood) });
    m.box(-118, -62, -88, 0, -32, 36, s(P.wood), { skip: ["top"] });
    m.box(62, 118, -88, 0, -32, 36, s(P.wood), { skip: ["top"] });
    m.box(-62, 62, -88, -20, 30, 36, s(P.woodDark), { skip: ["top", "px", "nx"] }); // modesty panel
    crt(m, -30, -96, 12);
    keyboard(m, -30, -96, -18);
    deskPhone(m, 40, -96, 12);
    m.cylinder(90, -14, -110, -96, 7, 6, { side: s(P.offWhite), top: s(P.coffee) }); // mug, full
    m.box(97, 101, -106, -100, -16, -12, s(P.offWhite)); // handle
    m.box(60, 110, -102, -96, 26, 30, s(P.chromeDark), { skip: ["bottom"] }); // nameplate
    return { key: "managerDesk", category: "furniture", name: "Big desk", ...built(m), shapes: [Shape.NORMAL], sizeX: 2, sizeY: 1, interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 240, note: "the manager's wooden desk with a CRT, phone, nameplate and a mug of coffee" };
}

function conferenceTable(): LibraryObject {
    const m = new MeshBuilder();
    m.box(-110, 110, -92, -84, -176, 176, { top: s(P.woodTop), side: s(P.woodDark), bottom: s(P.wood) });
    m.box(-40, 40, -84, 0, -140, -100, s(P.wood), { skip: ["top"] });
    m.box(-40, 40, -84, 0, 100, 140, s(P.wood), { skip: ["top"] });
    return { key: "conferenceTable", category: "furniture", name: "Conference table", ...built(m), shapes: [Shape.NORMAL], sizeX: 2, sizeY: 3, interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 80, note: "long wooden conference table on two pedestals (2x3 tiles)" };
}

function tvCart(): LibraryObject {
    const m = new MeshBuilder();
    const legs = [[-40, -24], [40, -24], [-40, 24], [40, 24]] as const;
    m.box(-44, 44, -110, -104, -28, 28, s(P.greyMetal)); // top shelf
    m.box(-44, 44, -50, -44, -28, 28, s(P.greyMetal)); // lower shelf
    for (const [x, z] of legs) {
        m.box(x - 3, x + 3, -104, -50, z - 3, z + 3, s(P.greyMetalDark), { skip: ["top", "bottom"] }); // between the shelves
        m.box(x - 3, x + 3, -44, -6, z - 3, z + 3, s(P.greyMetalDark), { skip: ["top", "bottom"] }); // under the lower shelf
        m.box(x - 4, x + 4, -6, 0, z - 4, z + 4, s(P.black)); // caster
    }
    m.box(-36, 36, -170, -110, -22, 26, { side: s(P.black), top: s(P.blackSoft), nz: flat(P.blackSoft) }, {
        skip: ["bottom"],
        insets: { nz: [rect(-30, 30, -164, -118, flat(P.screenDark))] },
    });
    return { key: "tvCart", category: "furniture", name: "TV cart", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 200, note: "a television on a wheeled cart" };
}

function receptionDesk(): LibraryObject {
    const m = new MeshBuilder();
    // 2x1 footprint: a counter whose front (-z) is an arc of five flat panels
    const n = 5, back = 40, lip = -94;
    const arc = (r: number, y: number): V3[] => Array.from({ length: n + 1 }, (_, i) => {
        const a = Math.PI - (i / n) * Math.PI; // from -x to +x
        return [120 * Math.cos(a), y, back - r * Math.sin(a)];
    });
    const front0 = arc(80, 0), frontT = arc(80, lip), inner = arc(60, lip), innerLow = arc(60, -86);
    for (let i = 0; i < n; i++) {
        const a = Math.PI - ((i + 0.5) / n) * Math.PI;
        const out: V3 = [Math.cos(a) * 0.3, 0, -Math.sin(a)];
        m.quad(front0[i], front0[i + 1], frontT[i + 1], frontT[i], out, s(P.laminateEdge)); // curved front
        m.quad(frontT[i], frontT[i + 1], inner[i + 1], inner[i], [0, -1, 0], s(P.laminate)); // counter top
        m.quad(inner[i], inner[i + 1], innerLow[i + 1], innerLow[i], [-out[0], 0, -out[2]], s(P.laminateSide)); // inner lip
    }
    m.box(-124, -120, lip, 0, back - 2, back + 2, s(P.laminateEdge)); // ends
    m.box(120, 124, lip, 0, back - 2, back + 2, s(P.laminateEdge));
    m.box(-80, 80, -86, -80, 0, 40, { top: s(P.laminate), side: s(P.laminateEdge) }, { skip: ["bottom"] }); // inner work surface
    m.box(-118, 118, -80, 0, 34, 40, s(P.laminateSide)); // back panel
    // a bowl of sweets standing on the counter top, full to the rim
    m.cylinder(55, -22, lip - 9, lip, 6, 8, { side: s(P.bowl), top: s(P.sweets) }, 8);
    for (const [x, z, c] of [[52, -24, P.sweets2], [57, -20, P.sweets2]] as const) m.box(x - 2, x + 2, lip - 12, lip - 9, z - 2, z + 2, s(c), { skip: ["bottom"] });
    deskPhone(m, -70, lip, -17);
    return { key: "receptionDesk", category: "furniture", name: "Reception desk", ...built(m), shapes: [Shape.NORMAL], sizeX: 2, sizeY: 1, interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 200, note: "curved reception counter with a bowl of sweets and a phone (2x1)" };
}

function filingCabinet(): LibraryObject {
    const m = new MeshBuilder();
    const drawers: Inset[] = [];
    for (let i = 0; i < 4; i++) drawers.push(rect(-26, 26, -128 + i * 31, -100 + i * 31, flat(P.greyMetalDark)));
    m.box(-28, 28, -132, 0, -22, 22, { side: s(P.greyMetal), top: s(P.greyMetalDark), nz: s(P.greyMetal) }, { insets: { nz: drawers } });
    for (let i = 0; i < 4; i++) m.box(-8, 8, -116 + i * 31, -112 + i * 31, -26, -22, s(P.chrome), { skip: ["pz"] });
    return { key: "filingCabinet", category: "furniture", name: "Filing cabinet", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 100, note: "grey four-drawer filing cabinet" };
}

function copier(): LibraryObject {
    const m = new MeshBuilder();
    m.box(-50, 50, -108, 0, -34, 34, { side: s(P.offWhite), top: s(P.offWhiteShadow) });
    m.box(-46, 26, -116, -108, -30, 30, s(P.offWhite), { skip: ["bottom"] }); // lid
    m.box(28, 48, -114, -108, -28, 28, { top: flat(P.screenDark), side: s(P.offWhite) }, { skip: ["bottom"] }); // panel
    m.box(-62, -50, -86, -82, -24, 24, s(P.offWhiteShadow), { skip: ["px"], insets: { top: [rect(-60, -52, -20, 20, flat(P.paper))] } }); // paper tray
    m.box(50, 60, -70, -66, -24, 24, s(P.offWhiteShadow), { skip: ["nx"] }); // output tray
    return { key: "copier", category: "appliance", name: "Copier", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 100, note: "photocopier with lid, control panel and paper trays" };
}

function fax(): LibraryObject {
    const m = new MeshBuilder();
    m.box(-26, 26, -70, -64, -20, 20, { top: s(P.laminate), side: s(P.laminateEdge) }); // stand top
    m.box(-22, 22, -64, 0, -16, 16, s(P.laminateSide), { skip: ["top"] });
    m.box(-22, 20, -84, -70, -16, 14, { side: s(P.offWhite), top: flat(P.offWhiteShadow) }, { skip: ["bottom"] });
    m.box(20, 26, -92, -70, -12, 12, s(P.offWhite), { skip: ["bottom", "nx"] }); // handset cradle at its side
    // a page curling out of the front edge
    m.quad([-18, -84, -16], [12, -84, -16], [12, -80, -26], [-18, -80, -26], [0, -1, -0.5], flat(P.paper), false);
    return { key: "fax", category: "appliance", name: "Fax machine", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 80, note: "fax machine on a small stand, a page half out" };
}

function waterDispenser(): LibraryObject {
    const m = new MeshBuilder();
    m.box(-20, 20, -108, 0, -20, 20, { side: s(P.offWhite), top: s(P.offWhiteShadow) }, { skip: ["top"] });
    m.box(-22, 22, -118, -108, -22, 22, s(P.offWhite)); // collar
    m.cylinder(0, 0, -176, -118, 16, 6, { side: s(P.coolerBlue, { alpha: 110 }) });
    m.cylinder(0, 0, -186, -176, 16, 6, { side: s(P.coolerBlueDeep, { alpha: 90 }), top: s(P.coolerBlueDeep, { alpha: 90 }) }, 7);
    m.box(-12, -6, -100, -92, -26, -20, s(P.tap), { skip: ["pz"] });
    m.box(6, 12, -100, -92, -26, -20, s(P.tap), { skip: ["pz"] });
    m.box(-14, 14, -84, -80, -26, -20, s(P.offWhiteShadow), { skip: ["pz"] }); // drip tray
    return { key: "waterDispenser", category: "appliance", name: "Water dispenser", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ambient: 40, contrast: 500, budget: 120, note: "white water dispenser with a translucent blue bottle" };
}

function fridge(): LibraryObject {
    const m = new MeshBuilder();
    m.box(-40, 40, -200, 0, -34, 34, { side: s(P.offWhite), top: s(P.offWhiteShadow) }, { insets: { nz: [rect(-40, 40, -132, -128, flat(P.offWhiteShadow))] } });
    m.box(24, 30, -190, -140, -38, -34, s(P.chromeDark), { skip: ["pz"] });
    m.box(24, 30, -120, -40, -38, -34, s(P.chromeDark), { skip: ["pz"] });
    return { key: "fridge", category: "appliance", name: "Fridge", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 60, note: "white fridge-freezer" };
}

function counter(): LibraryObject {
    const m = new MeshBuilder();
    m.box(-126, 126, -96, 0, -40, 40, s(P.wood), {
        skip: ["top"],
        insets: { nz: [rect(-44, -42, -90, -10, flat(P.woodDark)), rect(42, 44, -90, -10, flat(P.woodDark))] }, // door gaps
    });
    m.box(-128, 128, -100, -96, -44, 44, { top: s(P.greyMetal), side: s(P.greyMetalDark) }); // worktop
    m.box(40, 92, -140, -100, -30, 2, { side: s(P.coffeeBlack), top: s(P.black) }, { skip: ["bottom"] }); // coffee machine
    m.cylinder(66, 16, -112, -100, 10, 6, { side: s(P.coffee), top: s(P.coffee) }); // the pot: coffee below...
    m.cylinder(66, 16, -124, -112, 10, 6, { side: s(P.glass, { alpha: 120 }), top: s(P.glass, { alpha: 120 }) }); // ...glass above
    m.box(-100, -60, -104, -100, -30, 10, s(P.offWhite), { skip: ["bottom"] }); // a tray
    return { key: "counter", category: "appliance", name: "Kitchen counter", ...built(m), shapes: [Shape.NORMAL], sizeX: 2, sizeY: 1, interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 120, note: "kitchen counter with a coffee machine (2x1)" };
}

function roundTable(): LibraryObject {
    const m = new MeshBuilder();
    m.cylinder(0, 0, -92, -86, 50, 10, { side: s(P.laminateEdge), top: s(P.laminate), bottom: s(P.laminateSide) });
    m.cylinder(0, 0, -86, -6, 5, 6, { side: s(P.greyMetalDark) });
    m.cylinder(0, 0, -6, 0, 26, 8, { side: s(P.greyMetalDark), top: s(P.greyMetal) }, 8);
    return { key: "roundTable", category: "furniture", name: "Table", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 120, note: "round break-room table on a single leg" };
}

function vendingMachine(): LibraryObject {
    const m = new MeshBuilder();
    const insets: Inset[] = [rect(-36, 36, -214, -200, flat(P.snack))]; // lit header
    for (let row = 0; row < 3; row++) {
        const y = -190 + row * 36;
        for (let col = 0; col < 3; col++) {
            const x0 = -34 + col * 20;
            insets.push(rect(x0, x0 + 14, y, y + 20, flat([P.snack, P.snack2, P.snack3][(row + col) % 3])));
        }
    }
    m.box(-40, 40, -220, 0, -30, 30, { side: s(P.vendingRed), top: s(P.vendingDark) }, { insets: { nz: insets } });
    m.quad([-36, -196, -32], [30, -196, -32], [30, -70, -32], [-36, -70, -32], [0, 0, -1], flat(P.glass, { alpha: 150 }), false); // glass, 2 proud
    m.box(32, 38, -160, -120, -32, -30, s(P.black), { skip: ["pz"] }); // coin slot
    m.box(-30, 20, -60, -40, -32, -30, s(P.vendingDark), { skip: ["pz"] }); // flap
    return { key: "vendingMachine", category: "appliance", name: "Vending machine", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ambient: 40, contrast: 500, budget: 100, note: "red vending machine with snacks behind glass" };
}

function pottedPlant(): LibraryObject {
    const m = new MeshBuilder();
    m.cylinder(0, 0, -44, 0, 16, 8, { side: s(P.terracotta), top: s(P.soil) }, 20);
    for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + (i % 2) * 0.2;
        const len = i % 2 ? 54 : 40, h = i % 2 ? 90 : 70;
        const tip: V3 = [Math.cos(a) * len, -44 - h, Math.sin(a) * len];
        const mid: V3 = [Math.cos(a) * len * 0.5, -44 - h * 0.75, Math.sin(a) * len * 0.5];
        const px = -Math.sin(a) * 7, pz = Math.cos(a) * 7;
        m.quad2([Math.cos(a) * 4, -44, Math.sin(a) * 4], [mid[0] + px, mid[1], mid[2] + pz], tip, [mid[0] - px, mid[1], mid[2] - pz], s(i % 2 ? P.leaf : P.leafLight));
    }
    return { key: "plant", category: "plant", name: "Potted plant", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OFFICE_LIGHT, budget: 120, note: "a potted plant that is doing better than you" };
}

// ---------------------------------------------------------------- outdoor (placeholders for the adventure world)

function fence(): LibraryObject {
    // a low rail fence on the tile's west edge: a post at the -z end and two rails running to the next
    // segment's post; the corner model is the two rails mitred (the corner draws them twice, mirrored)
    const post = { side: s(N.fenceWoodDark), top: s(N.fenceWood) };
    const rail = { side: s(N.fenceWood), top: s(N.fenceWood) };
    const g = withCorner((m, miter) => {
        if (miter) {
            m.wallPrism(-62, -58, -58, -50, 64, true, rail);
            m.wallPrism(-62, -58, -30, -22, 64, true, rail);
        } else {
            m.box(W0, -56, -76, 0, -64, -56, post);
            m.box(-62, -58, -58, -50, -56, 64, rail, { skip: ["nz", "pz"] });
            m.box(-62, -58, -30, -22, -56, 64, rail, { skip: ["nz", "pz"] });
        }
    });
    return { key: "fence", category: "wall", name: "Fence", ...g, shapes: [Shape.WALL, Shape.WALL_CORNER], interactive: 0, ...OUTDOOR_LIGHT, ...WALL_DECOR, budget: 60, note: "a low wooden rail fence; blocks its edge (walkable: false), a gap with walkable: true on the placement" };
}

function oakTree(): LibraryObject {
    const m = new MeshBuilder();
    // trunk (open top: the crown's underside closes it), then a two-part crown butting at its widest ring
    m.cylinder(0, 0, -150, 0, 16, 6, { side: s(N.bark) }, 11);
    m.cylinder(0, 0, -270, -150, 74, 8, { side: s(N.oakLeafDark), bottom: s(N.oakLeafDark) }, 112);
    m.cylinder(0, 0, -400, -270, 112, 8, { side: s(N.oakLeaf), top: s(N.oakLeafLight) }, 58);
    return { key: "oakTree", category: "nature", name: "Tree", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OUTDOOR_LIGHT, maxHeight: 480, budget: 80, note: "a broad-leafed tree, a placeholder: bark trunk, two-part crown overhanging its tile; 400 tall" };
}

function pineTree(): LibraryObject {
    const m = new MeshBuilder();
    m.cylinder(0, 0, -60, 0, 12, 6, { side: s(N.bark) }, 10);
    m.cylinder(0, 0, -190, -60, 84, 8, { side: s(N.pineDark), bottom: s(N.pineDark) }, 44);
    m.cylinder(0, 0, -320, -190, 66, 8, { side: s(N.pine), bottom: s(N.pineDark) }, 30);
    m.cylinder(0, 0, -460, -320, 46, 8, { side: s(N.pine), bottom: s(N.pineDark) }, 0);
    return { key: "pineTree", category: "nature", name: "Pine", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OUTDOOR_LIGHT, maxHeight: 480, budget: 100, note: "a tall pine in three tiers, a placeholder; 460 tall" };
}

function rock(): LibraryObject {
    const m = new MeshBuilder();
    m.cylinder(0, 0, -44, 0, 54, 6, { side: s(N.boulder, { flat: true }), top: s(N.boulderDark, { flat: true }) }, 30);
    m.cylinder(0, 0, -58, -44, 30, 6, { side: s(N.moss, { flat: true }) }, 16);
    return { key: "rock", category: "nature", name: "Rock", ...built(m), shapes: [Shape.NORMAL], interactive: 1, actions: ["Look at"], ...OUTDOOR_LIGHT, budget: 60, note: "a flat-shaded boulder with a mossy cap, a placeholder" };
}

function flowers(): LibraryObject {
    const m = new MeshBuilder();
    const spots: Array<[number, number, number, number]> = [[-30, -24, 16, N.petalRed], [18, -34, 20, N.petalYellow], [32, 20, 14, N.petalWhite], [-14, 30, 18, N.petalYellow]];
    for (const [x, z, h, petal] of spots) {
        m.box(x - 1, x + 1, -h, 0, z - 1, z + 1, s(N.stem), { skip: ["top"] });
        m.box(x - 5, x + 5, -h - 5, -h, z - 5, z + 5, { side: s(petal), top: s(petal), bottom: s(N.stem) });
    }
    return { key: "flowers", category: "nature", name: "Flowers", ...built(m), shapes: [Shape.NORMAL], solid: false, interactive: 0, ...OUTDOOR_LIGHT, budget: 100, note: "a patch of wild flowers; a walk-through decoration (not solid, walkable)" };
}

/** The framework's own objects: loc ids from 61000 in this order, before every game object. */
export function frameworkObjects(): LibraryObject[] {
    // assigned in place: a spread would drop the non-enumerable `authored` meshes
    const inSet = (set: string, objects: LibraryObject[]) => objects.map((o) => Object.assign(o, { set: o.set ?? set }));
    return [
        ...inSet("office", [
            drywall(), partition(), glassWall(), glassDoor(), windowBlinds(), exitDoor(), exitSign(), clock(), whiteboard(), lightPanel(),
            desk(), paperStack(), swivelChair(), guestChair(), managerDesk(), conferenceTable(), tvCart(), receptionDesk(), filingCabinet(),
            copier(), fax(), waterDispenser(), fridge(), counter(), roundTable(), vendingMachine(), pottedPlant(),
        ]),
        ...inSet("adventure", [fence(), oakTree(), pineTree(), rock(), flowers()]),
    ];
}

export function libraryObjects(): LibraryObject[] {
    const list = [...frameworkObjects(), ...inGameOrder([...generatedObjects(), ...gameObjects()])];
    const over: string[] = [];
    for (const o of list) {
        for (const mesh of [o.mesh, o.cornerMesh].filter((x): x is Mesh => !!x)) {
            if (mesh.faces.length > o.budget) over.push(`${o.key}: ${mesh.faces.length} > budget ${o.budget}`);
            if (mesh.faces.length > 400) over.push(`${o.key}: over the style guide's 400-triangle ceiling`);
            const top = -Math.min(0, ...mesh.vertices.map((v) => v[1]));
            if (top > heightCap(o)) over.push(`${o.key}: ${top} tall, over its height cap ${heightCap(o)}`);
        }
        if (heightCap(o) > TALL_MAX) over.push(`${o.key}: height cap ${heightCap(o)} over ${TALL_MAX}`);
        if (heightCap(o) > STOREY && o.budget > TALL_BUDGET) over.push(`${o.key}: taller than a storey with a budget over ${TALL_BUDGET}`);
    }
    if (over.length) throw new Error(`triangle budgets: ${over.join("; ")}`);
    return list;
}


/** One palette row per object: what the editor needs without the meshes. */
export type LibraryEntry = {
    key: string;
    name: string;
    category: ObjectCategory;
    /** tiles covered at rotation 0 (w east-west, h north-south); walls and decorations are 1 x 1 edges */
    footprint: { w: number; h: number };
    /** LocModelType values the object can be placed with (the first is the default) */
    shapes: number[];
    rotations: number[];
    /** owns its tiles (shape NORMAL: no second solid object on them) */
    solid: boolean;
    /** the walk passes it (default `!solid`); false blocks its footprint or closes its edge */
    walkable: boolean;
    /** the model's height in model units (240 = one storey) and the most it may be */
    height: number;
    maxHeight: number;
    budget: number;
    triangles: number;
    cornerTriangles?: number;
    note: string;
    fx?: ObjectFx;
    set?: string;
};

export function libraryIndex(objects: LibraryObject[] = libraryObjects()): LibraryEntry[] {
    return objects.map((o) => ({
        key: o.key,
        name: o.name,
        category: o.category,
        footprint: { w: o.sizeX ?? 1, h: o.sizeY ?? 1 },
        shapes: [...o.shapes],
        rotations: [0, 1, 2, 3],
        solid: o.solid !== false,
        walkable: o.walkable ?? o.solid === false,
        height: -Math.min(0, ...o.mesh.vertices.map((v) => v[1])),
        maxHeight: heightCap(o),
        budget: o.budget,
        triangles: o.mesh.faces.length,
        cornerTriangles: o.cornerMesh?.faces.length,
        note: o.note,
        ...(o.fx ? { fx: o.fx } : {}),
        ...(o.set ? { set: o.set } : {}),
    }));
}
