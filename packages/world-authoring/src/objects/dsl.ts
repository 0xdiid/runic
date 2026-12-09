// The object DSL (docs/mvd/WORLD-EDITOR-V2-SPEC.md §6.4): a generated object is DATA, never code. A model (or a
// person) describes an object as a list of primitive parts with palette colours; `interpret` maps each part
// onto the same MeshBuilder calls the hand-written generators in library.ts use (a switch over `prim`, no
// eval) and returns a LibraryObject exactly like theirs. `validateSpec` runs the checks in the spec's order:
// semantics (keys, footprint containment, height, palette) → build → budget → overlap (modelOffenders) →
// the model codec round trip. Every issue is `{rule, message, at}` so the AI loop can hand it back verbatim.
//
// Units: 1/128 tile, x east, z north, y UP in the DSL (0 is the floor); the interpreter flips y to the RS
// y-down space. A w x h footprint spans x -64w..64w, z -64h..64h around the anchor tile's centre; the front
// of furniture faces -z (south at rotation 0). Walls sit inside the tile on its WEST edge (x from -64),
// wall decorations are modelled from the wall's inner face (x = -52) outward (library.ts header).
//
// Colours come from the spec's STYLE PACK (the game's styles/<id>.json, the per-region house style): a
// palette name of that pack, or a free hsl() inside the pack's ranges. A room's active pack
// (the rooms' styles.json) is what validation holds a new object to.
//
// The shape is chosen for strict tool schemas (no optional fields, no unions beyond the part kind): every
// field is present; unused ones are 0, "" or [].

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { objectFxProblems, type ObjectFx } from "../fx.ts";
import { Shape } from "../loc.ts";
import { decodeModelV1, encodeModelV1, packHsl, type Mesh } from "../model.ts";
import { modelOffenders } from "../overlap.ts";
import { gameGeneratedDir } from "./game.ts";
import type { LibraryObject } from "./library.ts";
import { OBJECT_CATEGORIES, STOREY, TALL_BUDGET, TALL_MAX, type ObjectCategory } from "../room-model.ts";
import { hash01, MeshBuilder, type FaceKey, type FaceStyle, type Inset } from "./mesh.ts";
import { hasPack, loadPack, packIds, type StylePack } from "../styles.ts";

/** a palette name of the spec's style pack (`oak`) or a free colour `hsl(h,s,l)` within the pack's ranges */
export type Colour = string;
export type DslFace = "top" | "bottom" | "px" | "nx" | "pz" | "nz";

export type BlockPart = {
    prim: "box" | "bevelBox" | "wallPrism" | "pane";
    /** [x, y, z] corners; a pane is flat along exactly one axis (min = max there) */
    min: [number, number, number];
    max: [number, number, number];
    /** bevelBox: the chamfer, else 0 */
    bevel: number;
    colour: Colour;
    /** per-face colours over `colour` */
    faces: Array<{ face: DslFace; colour: Colour }>;
    /** faces butting another part (omitted) */
    skip: DslFace[];
    /** decals that are cells of a face (screens, drawers): u/v in the face's own axes, DSL y-up */
    insets: Array<{ face: Exclude<DslFace, "bottom">; u0: number; u1: number; v0: number; v1: number; colour: Colour }>;
    flat: boolean;
    /** 0 opaque .. 200 */
    alpha: number;
};

export type RoundPart = {
    prim: "cylinder" | "cone";
    /** [x, z] of the axis */
    centre: [number, number];
    yMin: number;
    yMax: number;
    radius: number;
    /** cylinder: the top radius (= radius for a straight one); cone: ignored (0) */
    radiusTop: number;
    segments: number;
    colour: Colour;
    /** cap colour, "" for the side colour */
    top: Colour;
    flat: boolean;
    alpha: number;
};

/**
 * Oriented primitives (DSL v2). All three fill the box min..max and need thickness on every axis.
 *  - cylinderX / cylinderZ: a horizontal cylinder (wheels, barrels on their side, logs, rails, pipes) whose axis
 *    runs along x or z; the cross-section is the ellipse inscribed in the other two extents. `top` colours the
 *    end caps ("" = the side colour); `skip` may hold px/nx (cylinderX) or pz/nz (cylinderZ) to drop a cap that
 *    butts another part. `dir` is "".
 *  - wedge: a ramp rising toward `dir` (px | nx | pz | nz): the surface runs from the box's floor on the opposite
 *    side up to its full height on the `dir` side. `colour` is the sides and back, `top` the slope ("" = colour);
 *    `skip` takes top (the slope), bottom, and the four sides (faces are named by the world side they face).
 */
export type OrientedPart = {
    prim: "cylinderX" | "cylinderZ" | "wedge";
    min: [number, number, number];
    max: [number, number, number];
    dir: "" | "px" | "nx" | "pz" | "nz";
    /** cylinders: 4, 5, 6, 8, 10 or 12 corners round (wedge: 0) */
    segments: number;
    colour: Colour;
    top: Colour;
    skip: DslFace[];
    flat: boolean;
    alpha: number;
};

/**
 * An organic lump (DSL v3): foliage canopies, bushes, rocks and boulders, hay heaps, sacks. The ellipsoid inscribed in
 * min..max, `segments` (5..12) around, its vertices pulled in by up to `lumpy` (0..0.4) of the radius from the
 * object's seed. A blob whose min y is 0 (or that rests on something: `seated`) is a dome on a flat base (a mound); otherwise it
 * closes underneath (a canopy around a trunk). `top` colours the upper half ("" = colour). Blobs may sink into other
 * parts (a canopy swallowing the trunk top, rocks piled into each other), as stock models do.
 */
export type BlobPart = {
    prim: "blob";
    min: [number, number, number];
    max: [number, number, number];
    segments: number;
    lumpy: number;
    seated: boolean;
    colour: Colour;
    top: Colour;
    flat: boolean;
    alpha: number;
};

/**
 * Shape modifiers of any part (DSL v3), applied to the part's own vertices: `taper` scales the part's horizontal
 * extent from 1 at its bottom to `taper` at its top (0.6 narrows a post or a trunk, 1.3 flares a bucket); `lean`
 * shifts its top by [x, z] units (a leaning post, a splayed leg); `yaw` turns it about its vertical axis by that many
 * degrees (-45..45; a crate set down askew, a plank off the square). A reshaped part may sink into its neighbours.
 */
export type PartShape = { taper: number; lean: [number, number]; yaw: number };

export type Part = (BlockPart | RoundPart | OrientedPart | BlobPart) & { shape?: PartShape };

export type ObjectSpec = {
    key: string;
    /** the style pack whose palette and rules the object follows (the game's styles/<id>.json) */
    style: string;
    name: string;
    category: ObjectCategory;
    footprint: { w: number; h: number };
    placement: "normal" | "wall" | "wallDecoration";
    solid: boolean;
    interactive: boolean;
    actions: string[];
    lighting: "office" | "bright" | "glow" | "natural" | "foliage";
    budget: number;
    note: string;
    parts: Part[];
    /**
     * wall placement only: the parts of the mitred corner model, drawn when the wall is placed as a corner (shape
     * 2, WALL_CORNER; the client draws the model mirrored and a quarter turn on, meeting on the diagonal z = x).
     * wallPrism parts here are mitred at their -z end. Absent or [] = the object has no corner model.
     */
    corner?: Part[];
    /**
     * DSL v3, OSRS irregularity: every vertex moves by up to `wobble` units (0..6) across and half that up or down, from a hash of its
     * position and `seed`, so hand-made things are never ruler-straight. Deterministic. Vertices on the floor keep
     * y 0, vertices on the footprint's edge stay on it, and no vertex moves more than a quarter of its shortest edge.
     */
    wobble?: number;
    seed?: number;
    /** renderer effects (fx.ts ObjectFx): a fire's glow, a plant's sway */
    fx?: ObjectFx;
};

export type Issue = { rule: string; message: string; at?: string };

export const NO_SHAPE: PartShape = { taper: 1, lean: [0, 0], yaw: 0 };
const isNoShape = (sh?: PartShape) => !sh || (sh.taper === 1 && sh.lean[0] === 0 && sh.lean[1] === 0 && sh.yaw === 0);

export const KEY_RE = /^[a-z][A-Za-z0-9]{2,31}$/;
export const MAX_PARTS = 40;
export const MAX_TRIANGLES = 400;
/**
 * the height a part may reach in the active pack: the pack's maxHeight, or its `tall.maxHeight` for an object of
 * a category the pack flags tall (the adventure pack: trees, towers, masts up to 720; everything else 480).
 */
export function heightLimit(pack: StylePack, category: ObjectCategory): number {
    const tall = pack.tall && pack.tall.categories.includes(category) ? pack.tall.maxHeight : 0;
    return Math.min(TALL_MAX, Math.max(pack.maxHeight, tall));
}

/** a part may reach this far past the footprint edge (spec §6.4) */
export const TOLERANCE = 2;
export const SEGMENTS = [4, 5, 6, 8, 10, 12];
/**
 * Loc lighting presets (added to the client's 64 / 768). office, bright and glow are the prologue's; natural and
 * foliage are the stock values measured on OSRS analogues (docs/research/osrs-style-analysis.md: most locs 0 / 0,
 * trees, bushes and plants 15 / 500), so the adventure world shades like the stock world around it.
 */
export const LIGHTING = { office: { ambient: 30, contrast: 500 }, bright: { ambient: 40, contrast: 500 }, glow: { ambient: 64, contrast: 500 }, natural: { ambient: 0, contrast: 0 }, foliage: { ambient: 15, contrast: 500 } } as const;
export const MAX_WOBBLE = 6;

const HSL_RE = /^hsl\(\s*(\d{1,2})\s*,\s*(\d)\s*,\s*(\d{1,3})\s*\)$/;

/** Resolve a colour against a style pack to packed HSL, or an issue. */
export function resolveColour(c: Colour, pack: StylePack): number | string {
    if (Object.hasOwn(pack.palette, c)) return packHsl(...pack.palette[c]);
    const m = HSL_RE.exec(c);
    if (!m) return `"${c}" is neither a ${pack.id} palette name nor hsl(h,s,l)`;
    const [h, s, l] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (h > 63) return `hue ${h} is over 63`;
    if (s < pack.ranges.s[0] || s > pack.ranges.s[1]) return `saturation ${s} is outside the ${pack.id} style's ${pack.ranges.s.join("..")}`;
    if (l < pack.ranges.l[0] || l > pack.ranges.l[1]) return `lightness ${l} is outside the ${pack.id} style's ${pack.ranges.l.join("..")}`;
    return packHsl(h, s, l);
}

const isRound = (p: Part): p is RoundPart & { shape?: PartShape } => p.prim === "cylinder" || p.prim === "cone";
const isOriented = (p: Part): p is OrientedPart & { shape?: PartShape } => p.prim === "cylinderX" || p.prim === "cylinderZ" || p.prim === "wedge";
const isBlob = (p: Part): p is BlobPart & { shape?: PartShape } => p.prim === "blob";

/** The x/z box the parts must stay inside (with TOLERANCE). */
export function envelope(spec: Pick<ObjectSpec, "placement" | "footprint">): { x: [number, number]; z: [number, number] } {
    if (spec.placement === "wall") return { x: [-64, -40], z: [-64, 64] };
    if (spec.placement === "wallDecoration") return { x: [-52, 0], z: [-64, 64] };
    return { x: [-64 * spec.footprint.w, 64 * spec.footprint.w], z: [-64 * spec.footprint.h, 64 * spec.footprint.h] };
}

/**
 * Semantic checks before anything is built (spec §6.4 validation step 2). `activePack`: the style pack of the
 * room the object is for; the spec must follow it.
 */
export function semanticIssues(spec: ObjectSpec, existingKeys: Iterable<string> = [], activePack?: string): Issue[] {
    const out: Issue[] = [];
    const add = (rule: string, message: string, at?: string) => out.push(at === undefined ? { rule, message } : { rule, message, at });
    if (!hasPack(spec.style)) return [{ rule: "style", message: `unknown style pack "${spec.style}" (have ${packIds().join(", ")})` }];
    if (activePack && spec.style !== activePack) add("style", `this room uses the "${activePack}" style pack; set style to "${activePack}" and use its palette`);
    const pack = loadPack(spec.style);
    if (!KEY_RE.test(spec.key)) add("key", `key "${spec.key}" must match ${KEY_RE.source} (camelCase, 3..32 characters)`);
    if (new Set(existingKeys).has(spec.key)) add("key", `key "${spec.key}" is already in the library; choose another`);
    if (!spec.name || spec.name.length > 32) add("name", "name must be 1..32 characters");
    if (spec.note.length > 120) add("note", "note must be at most 120 characters");
    if (spec.actions.length > 3 || spec.actions.some((a) => !a || a.length > 16)) add("actions", "at most 3 actions of 1..16 characters");
    const { w, h } = spec.footprint;
    if (![1, 2, 3].includes(w) || ![1, 2, 3].includes(h)) add("footprint", "footprint w and h must be 1, 2 or 3");
    const wantCat: Record<ObjectSpec["placement"], ObjectCategory[]> = { wall: ["wall", "village"], wallDecoration: ["wall-decoration"], normal: OBJECT_CATEGORIES.filter((c) => c !== "wall" && c !== "wall-decoration") };
    if (!wantCat[spec.placement]?.includes(spec.category)) add("category", `placement "${spec.placement}" needs category ${wantCat[spec.placement]?.join(" or ")}`);
    if (spec.placement !== "normal" && (w !== 1 || h !== 1)) add("footprint", "walls and wall decorations are 1 x 1");
    const ceiling = Math.min(MAX_TRIANGLES, pack.maxTriangles);
    if (!Number.isInteger(spec.budget) || spec.budget < 1 || spec.budget > ceiling) add("budget", `budget must be an integer 1..${ceiling}`);
    const allParts = [...spec.parts, ...(spec.corner ?? [])];
    const top = Math.max(0, ...allParts.map((p) => (isRound(p) ? p.yMax : Array.isArray((p as BlockPart).max) ? (p as BlockPart).max[1] : 0)));
    const cap = heightLimit(pack, spec.category);
    if (top > STOREY && spec.budget > TALL_BUDGET) add("budget", `an object taller than ${STOREY} keeps a budget of at most ${TALL_BUDGET}`);
    if (!spec.parts.length) add("parts", "an object needs at least one part");
    if (spec.corner?.length && spec.placement !== "wall") add("corner", "only a wall (placement wall) has a corner model");
    for (const p of objectFxProblems(spec.fx)) add("fx", p);
    if ((spec.corner?.length ?? 0) > MAX_PARTS) add("parts", `at most ${MAX_PARTS} corner parts (got ${spec.corner?.length})`);
    if (spec.parts.length > MAX_PARTS) add("parts", `at most ${MAX_PARTS} parts (got ${spec.parts.length})`);
    const env = envelope(spec);
    const inX = (x: number) => x >= env.x[0] - TOLERANCE && x <= env.x[1] + TOLERANCE;
    const inZ = (z: number) => z >= env.z[0] - TOLERANCE && z <= env.z[1] + TOLERANCE;
    const colour = (c: Colour, at: string) => {
        const r = resolveColour(c, pack);
        if (typeof r === "string") add("palette", r, at);
    };
    if (spec.wobble !== undefined && (!(spec.wobble >= 0) || spec.wobble > MAX_WOBBLE)) add("wobble", `wobble must be 0..${MAX_WOBBLE} units`);
    if (spec.seed !== undefined && !Number.isInteger(spec.seed)) add("wobble", "seed must be an integer");
    const checkPart = (p: Part, at: string) => {
        const fin = (n: number) => Number.isFinite(n);
        if (p.alpha < 0 || p.alpha > 200) add("alpha", "alpha must be 0..200", at);
        colour(p.colour, at);
        if (p.shape) {
            const sh = p.shape;
            if (!Array.isArray(sh.lean) || sh.lean.length !== 2 || ![sh.taper, sh.yaw, ...sh.lean].every(fin)) add("shape", "shape must be {taper, lean: [x, z], yaw} with finite numbers (1, [0, 0], 0 for none)", at);
            else {
                if (sh.taper < 0 || sh.taper > 2) add("shape", "taper must be 0..2 (1 = straight)", at);
                if (Math.abs(sh.lean[0]) > 64 || Math.abs(sh.lean[1]) > 64) add("shape", "lean must be within 64 units", at);
                if (Math.abs(sh.yaw) > 45) add("shape", "yaw must be -45..45 degrees", at);
                if (!isNoShape(sh) && p.prim === "wallPrism") add("shape", "a wallPrism cannot be reshaped (walls meet their neighbours exactly)", at);
            }
        }
        if (isBlob(p)) {
            if (p.min.length !== 3 || p.max.length !== 3 || ![...p.min, ...p.max, p.lumpy].every(fin)) return add("shape", "min and max must be [x, y, z] with finite numbers", at);
            if ([0, 1, 2].some((k) => p.min[k] >= p.max[k])) add("shape", "a blob needs thickness on every axis (min < max)", at);
            if (!Number.isInteger(p.segments) || p.segments < 5 || p.segments > 12) add("shape", "blob segments must be 5..12", at);
            if (p.lumpy < 0 || p.lumpy > 0.4) add("shape", "lumpy must be 0..0.4", at);
            if (p.min[1] < 0) add("bounds", "below the floor (y < 0)", at);
            if (p.max[1] > cap) add("bounds", `taller than ${cap} (${p.max[1]})`, at);
            if (!inX(p.min[0]) || !inX(p.max[0]) || !inZ(p.min[2]) || !inZ(p.max[2])) add("footprint", `reaches outside the footprint (x ${env.x.join("..")}, z ${env.z.join("..")})`, at);
            if (p.top) colour(p.top, `${at} top`);
            return;
        }
        if (isRound(p)) {
            if (![p.centre[0], p.centre[1], p.yMin, p.yMax, p.radius, p.radiusTop].every(fin) || p.centre.length !== 2) add("shape", "centre must be [x, z] and every number finite", at);
            if (!SEGMENTS.includes(p.segments)) add("shape", `segments must be one of ${SEGMENTS.join(", ")}`, at);
            if (!(p.radius > 0)) add("shape", "radius must be > 0", at);
            if (p.prim === "cylinder" && !(p.radiusTop >= 0)) add("shape", "radiusTop must be >= 0", at);
            if (!(p.yMax > p.yMin) || p.yMin < 0) add("bounds", `y must run upward from >= 0 (got ${p.yMin}..${p.yMax})`, at);
            if (p.yMax > cap) add("bounds", `taller than ${cap} (${p.yMax})`, at);
            const r = Math.max(p.radius, p.prim === "cylinder" ? p.radiusTop : 0);
            if (!inX(p.centre[0] - r) || !inX(p.centre[0] + r) || !inZ(p.centre[1] - r) || !inZ(p.centre[1] + r)) add("footprint", `reaches outside the footprint (x ${env.x.join("..")}, z ${env.z.join("..")})`, at);
            if (p.top) colour(p.top, `${at} top`);
            return;
        }
        if (isOriented(p)) {
            if (p.min.length !== 3 || p.max.length !== 3 || ![...p.min, ...p.max].every(fin)) return add("shape", "min and max must be [x, y, z] with finite numbers", at);
            if ([0, 1, 2].some((k) => p.min[k] > p.max[k]) || [0, 1, 2].some((k) => p.min[k] === p.max[k])) add("shape", "an oriented part needs thickness on every axis (min < max)", at);
            if (p.min[1] < 0) add("bounds", "below the floor (y < 0)", at);
            if (p.max[1] > cap) add("bounds", `taller than ${cap} (${p.max[1]})`, at);
            if (!inX(p.min[0]) || !inX(p.max[0]) || !inZ(p.min[2]) || !inZ(p.max[2])) add("footprint", `reaches outside the footprint (x ${env.x.join("..")}, z ${env.z.join("..")})`, at);
            if (p.prim === "wedge") {
                if (!["px", "nx", "pz", "nz"].includes(p.dir)) add("shape", "a wedge needs dir px, nx, pz or nz (the side it rises toward)", at);
            } else {
                if (p.dir !== "") add("shape", "dir is only for a wedge; use \"\"", at);
                if (!SEGMENTS.includes(p.segments)) add("shape", `segments must be one of ${SEGMENTS.join(", ")}`, at);
                const ends = p.prim === "cylinderX" ? ["px", "nx"] : ["pz", "nz"];
                if (p.skip.some((f) => !ends.includes(f))) add("shape", `${p.prim} skip may only hold its end caps: ${ends.join(", ")}`, at);
            }
            if (p.top) colour(p.top, `${at} top`);
            return;
        }
        if (p.min.length !== 3 || p.max.length !== 3 || ![...p.min, ...p.max].every(fin)) {
            add("shape", "min and max must be [x, y, z] with finite numbers", at);
            return;
        }
        const flatAxes = [0, 1, 2].filter((k) => p.min[k] === p.max[k]);
        if ([0, 1, 2].some((k) => p.min[k] > p.max[k])) add("shape", "min must not exceed max on any axis", at);
        if (p.prim === "pane" ? flatAxes.length !== 1 : flatAxes.length !== 0) add("shape", p.prim === "pane" ? "a pane is flat along exactly one axis (min = max there)" : "a solid part needs thickness on every axis", at);
        if (p.min[1] < 0) add("bounds", "below the floor (y < 0)", at);
        if (p.max[1] > cap) add("bounds", `taller than ${cap} (${p.max[1]})`, at);
        if (!inX(p.min[0]) || !inX(p.max[0]) || !inZ(p.min[2]) || !inZ(p.max[2])) add("footprint", `reaches outside the footprint (x ${env.x.join("..")}, z ${env.z.join("..")})`, at);
        if (p.prim === "bevelBox") {
            const half = Math.min(p.max[0] - p.min[0], p.max[2] - p.min[2]) / 2;
            if (!(p.bevel > 0) || p.bevel >= half || p.bevel >= p.max[1] - p.min[1]) add("shape", "bevel must be > 0 and smaller than half the box", at);
        }
        if (p.prim === "wallPrism" && spec.placement !== "wall") add("shape", "wallPrism is for wall objects only", at);
        for (const f of p.faces) colour(f.colour, `${at} face ${f.face}`);
        for (const ins of p.insets) colour(ins.colour, `${at} inset on ${ins.face}`);
    };
    spec.parts.forEach((p, i) => checkPart(p, `parts[${i}] ${p.prim}`));
    (spec.corner ?? []).forEach((p, i) => checkPart(p, `corner[${i}] ${p.prim}`));
    return out;
}

/** The part's RS-space box (y down). */
const rs = (p: BlockPart) => ({ x0: p.min[0], x1: p.max[0], yTop: -p.max[1], yBottom: -p.min[1], z0: p.min[2], z1: p.max[2] });

function style(c: Colour, p: { flat: boolean; alpha: number }, pack: StylePack): FaceStyle {
    const color = resolveColour(c, pack);
    if (typeof color === "string") throw new Error(color);
    const st: FaceStyle = { color };
    if (p.flat) st.flat = true;
    if (p.alpha) st.alpha = p.alpha;
    return st;
}

/**
 * Mesh and volumes for a spec (throws on an unresolvable colour; run semanticIssues first). `corner` builds the
 * mitred corner model of a wall from spec.corner instead of the straight one. `pack` replaces the spec's style
 * pack.
 */
export function buildMesh(spec: Pick<ObjectSpec, "style" | "parts" | "corner" | "seed" | "wobble" | "placement" | "footprint">, corner = false, wobble = true, packOverride?: StylePack): { mesh: Mesh; volumes: MeshBuilder["volumes"] } {
    const root = new MeshBuilder();
    const pack = packOverride ?? loadPack(spec.style);
    const seed = spec.seed ?? 0;
    const parts = corner ? spec.corner ?? [] : spec.parts;
    parts.forEach((p, idx) => {
        // a plain part is built straight into the model; a blob or a reshaped part is built on its own, its
        // vertices moved, and merged in
        if (!isBlob(p) && isNoShape(p.shape)) return addPart(root, p, pack, corner);
        const sub = new MeshBuilder();
        if (isBlob(p)) {
            const side = style(p.colour, p, pack);
            const upper = p.top ? style(p.top, p, pack) : undefined;
            sub.blob(p.min[0], p.max[0], -p.max[1], -p.min[1], p.min[2], p.max[2], p.segments, p.lumpy, (seed * 131 + idx * 7919 + (corner ? 17 : 0)) | 0, { side, upper }, p.seated || p.min[1] === 0);
        } else addPart(sub, p, pack, corner);
        root.merge(sub, shaper(sub.vertices, p.shape ?? NO_SHAPE));
    });
    const mesh = root.build();
    if (spec.wobble && wobble) wobbleMesh(mesh, spec.wobble, seed, envelope(spec));
    return { mesh, volumes: root.volumes };
}

/** The taper / lean / yaw of a part as a vertex map in RS space (y down), about the part's own vertical axis. */
function shaper(vs: Array<[number, number, number]>, sh: PartShape): (v: [number, number, number]) => [number, number, number] {
    if (isNoShape(sh) || !vs.length) return (v) => v;
    const xs = vs.map((v) => v[0]), ys = vs.map((v) => v[1]), zs = vs.map((v) => v[2]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    const yTop = Math.min(...ys), yBottom = Math.max(...ys), h = Math.max(1e-6, yBottom - yTop);
    const a = (sh.yaw * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    return ([x, y, z]) => {
        const t = (yBottom - y) / h; // 0 at the bottom, 1 at the top
        const k = 1 + (sh.taper - 1) * t;
        const dx = (x - cx) * k, dz = (z - cz) * k;
        // DSL z north is RS z north; a positive yaw turns counter-clockwise seen from above
        return [cx + dx * c - dz * s + sh.lean[0] * t, y, cz + dx * s + dz * c + sh.lean[1] * t];
    };
}

/**
 * Seeded wobble (ObjectSpec.wobble), in place: every vertex moves along a SMOOTH displacement field (three seeded
 * sine waves per axis, wavelengths 37..71 units), not by independent noise. A smooth field with a gentle gradient
 * (under 0.8 at the 6-unit maximum) bends the whole model like hand-made work: parts stacked on each other move
 * together (no cracks), faces side by side in one plane stay side by side (no overlaps), nothing turns inside out.
 * Vertical movement is half the horizontal; all of it fades to nothing at the floor and at the footprint's edge, so a model
 * still stands on y 0 and walls still meet their neighbours.
 */
function wobbleMesh(mesh: Mesh, amount: number, seed: number, env: { x: [number, number]; z: [number, number] }): void {
    const waves = [0, 1, 2].map((axis) =>
        [37, 53, 71].map((len, j) => {
            const r = (k: number) => hash01(seed, axis * 97 + j * 13 + k);
            // a random direction (mostly horizontal) and phase per wave
            const th = r(1) * Math.PI * 2, el = (r(2) - 0.5) * 1.2;
            const k = (Math.PI * 2) / len;
            return { kx: Math.cos(th) * Math.cos(el) * k, ky: Math.sin(el) * k, kz: Math.sin(th) * Math.cos(el) * k, ph: r(3) * Math.PI * 2 };
        }),
    );
    const field = (axis: number, x: number, y: number, z: number) => waves[axis].reduce((t, w) => t + Math.sin(w.kx * x + w.ky * y + w.kz * z + w.ph), 0) / 3;
    const fade = (d: number) => Math.max(0, Math.min(1, d / 16));
    mesh.vertices = mesh.vertices.map(([x, y, z]) => {
        const edge = Math.min(fade(x - env.x[0]), fade(env.x[1] - x), fade(z - env.z[0]), fade(env.z[1] - z));
        const floor = fade(-y);
        return [
            Math.round(x + amount * edge * field(0, x, y, z)) || 0, // `|| 0` folds -0 (the codec writes 0)
            Math.min(0, Math.round(y + 0.5 * amount * floor * edge * field(1, x, y, z))) || 0,
            Math.round(z + amount * edge * field(2, x, y, z)) || 0,
        ];
    });
}

function addPart(m: MeshBuilder, p: Part, pack: StylePack, corner: boolean): void {
    {
        if (isRound(p)) {
            const side = style(p.colour, p, pack);
            const top = p.top ? style(p.top, p, pack) : side;
            const rTop = p.prim === "cone" ? 0 : p.radiusTop;
            // no bottom cap: a round part stands on the floor or on another part (library.ts construction rules)
            m.cylinder(p.centre[0], p.centre[1], -p.yMax, -p.yMin, p.radius, p.segments, { side, top }, rTop);
            return;
        }
        if (isOriented(p)) {
            const b = { x0: p.min[0], x1: p.max[0], yTop: -p.max[1], yBottom: -p.min[1], z0: p.min[2], z1: p.max[2] };
            const side = style(p.colour, p, pack);
            const alt = p.top ? style(p.top, p, pack) : side;
            if (p.prim === "wedge") m.wedge(p.dir as "px", b.x0, b.x1, b.yTop, b.yBottom, b.z0, b.z1, { side, slope: alt }, p.skip);
            else m.cylinderAxis(p.prim === "cylinderX" ? 0 : 2, b.x0, b.x1, b.yTop, b.yBottom, b.z0, b.z1, p.segments, { side, end: alt }, p.skip.filter((f): f is "nx" | "px" | "nz" | "pz" => f === "nx" || f === "px" || f === "nz" || f === "pz"));
            return;
        }
        if (isBlob(p)) return;
        const b = rs(p);
        const base = style(p.colour, p, pack);
        const faces: Partial<Record<DslFace, FaceStyle>> = {};
        for (const f of p.faces) faces[f.face] = style(f.colour, p, pack);
        const vertical = (f: DslFace) => f !== "top" && f !== "bottom";
        const insets: Partial<Record<FaceKey, Inset[]>> = {};
        for (const i of p.insets) {
            // vertical faces carry v in DSL y-up: flip to RS y-down
            const v0 = vertical(i.face) ? -i.v1 : i.v0;
            const v1 = vertical(i.face) ? -i.v0 : i.v1;
            (insets[i.face] ??= []).push({ u0: i.u0, u1: i.u1, v0, v1, style: style(i.colour, p, pack) });
        }
        switch (p.prim) {
            case "box":
                m.box(b.x0, b.x1, b.yTop, b.yBottom, b.z0, b.z1, { side: base, top: faces.top ?? base, bottom: faces.bottom ?? base, px: faces.px, nx: faces.nx, pz: faces.pz, nz: faces.nz }, { skip: [...p.skip], insets });
                break;
            case "bevelBox":
                m.bevelBox(b.x0, b.x1, b.yTop, b.yBottom, b.z0, b.z1, p.bevel, { side: base, top: faces.top ?? base, bottom: faces.bottom ?? base }, p.skip.includes("bottom"));
                break;
            case "wallPrism":
                m.wallPrism(b.x0, b.x1, b.yTop, b.yBottom, b.z1, corner, { side: base, top: faces.top ?? base, px: faces.px, nx: faces.nx, end: faces.pz }, { skip: p.skip.filter((k): k is "top" | "px" | "nx" | "bottom" => k === "top" || k === "px" || k === "nx" || k === "bottom"), capEnd: !p.skip.includes("pz") });
                break;
            case "pane": {
                const axis = [0, 1, 2].find((k) => p.min[k] === p.max[k])!;
                const [x0, x1, yt, yb, z0, z1] = [b.x0, b.x1, b.yTop, b.yBottom, b.z0, b.z1];
                if (axis === 0) m.quad2([x0, yt, z0], [x0, yt, z1], [x0, yb, z1], [x0, yb, z0], base);
                else if (axis === 1) m.quad2([x0, yt, z0], [x1, yt, z0], [x1, yt, z1], [x0, yt, z1], base);
                else m.quad2([x0, yt, z0], [x1, yt, z0], [x1, yb, z0], [x0, yb, z0], base);
                break;
            }
        }
    }
}

/** A spec as a library object (the same shape the hand-written generators return). */
export function interpret(spec: ObjectSpec): LibraryObject {
    const { mesh, volumes } = buildMesh(spec);
    const hasCorner = spec.placement === "wall" && (spec.corner?.length ?? 0) > 0;
    const cornerBuilt = hasCorner ? buildMesh(spec, true) : undefined;
    const light = LIGHTING[spec.lighting] ?? LIGHTING.office;
    const shapes = spec.placement === "wall" ? (hasCorner ? [Shape.WALL, Shape.WALL_CORNER] : [Shape.WALL]) : spec.placement === "wallDecoration" ? [Shape.WALL_DECORATION_INSIDE] : [Shape.NORMAL];
    const o: LibraryObject = {
        key: spec.key,
        category: spec.category,
        name: spec.name,
        mesh,
        volumes,
        shapes,
        interactive: spec.interactive ? 1 : 0,
        ambient: light.ambient,
        contrast: light.contrast,
        budget: spec.budget,
        note: spec.note,
    };
    if (cornerBuilt) {
        o.cornerMesh = cornerBuilt.mesh;
        o.cornerVolumes = cornerBuilt.volumes;
    }
    if (spec.wobble) {
        // the overlap rules hold the authored geometry (validateSpec, cache-build overlap-model); not serialised
        Object.defineProperty(o, "authored", { value: { mesh: buildMesh(spec, false, false).mesh, cornerMesh: hasCorner ? buildMesh(spec, true, false).mesh : undefined }, enumerable: false });
    }
    const top = -Math.min(0, ...mesh.vertices.map((v) => v[1]), ...(cornerBuilt?.mesh.vertices.map((v) => v[1]) ?? []));
    if (top > STOREY) o.maxHeight = top;
    if (spec.footprint.w !== 1) o.sizeX = spec.footprint.w;
    if (spec.footprint.h !== 1) o.sizeY = spec.footprint.h;
    if (!spec.solid) o.solid = false;
    if (spec.actions.length) o.actions = [...spec.actions];
    if (spec.placement === "wall") o.decorDisplacement = 1;
    if (spec.fx) o.fx = spec.fx;
    return o;
}

/** `warnings`: the style pack's soft targets (styleLint); they never fail a spec. */
export type Validation = { ok: boolean; issues: Issue[]; object?: LibraryObject; triangles: number; warnings?: Issue[] };

/** Every check of spec §6.4 in order; `object` is set when the spec builds. */
export function validateSpec(spec: ObjectSpec, existingKeys: Iterable<string> = [], activePack?: string): Validation {
    const issues = semanticIssues(spec, existingKeys, activePack);
    if (issues.length) return { ok: false, issues, triangles: 0 };
    let object: LibraryObject;
    try {
        object = interpret(spec);
    } catch (e) {
        return { ok: false, issues: [{ rule: "build", message: (e as Error).message }], triangles: 0 };
    }
    const tris = object.mesh.faces.length;
    if (!tris) issues.push({ rule: "build", message: "the parts produced no faces (every face skipped?)" });
    if (tris > spec.budget) issues.push({ rule: "budget", message: `${tris} triangles is over the object's budget of ${spec.budget}; merge or drop parts, use fewer cylinder segments` });
    if (tris > MAX_TRIANGLES) issues.push({ rule: "budget", message: `${tris} triangles is over the house ceiling of ${MAX_TRIANGLES}` });
    // the overlap rules hold the AUTHORED geometry; the wobble then bends it as a whole (its T-junction slivers are
    // a unit or two wide and not authoring mistakes)
    const authored = object.authored?.mesh ?? object.mesh;
    const authoredCorner = object.authored?.cornerMesh ?? object.cornerMesh;
    for (const o of modelOffenders(spec.key, authored, object.volumes ?? [])) issues.push({ rule: "overlap", message: `${o.detail}: parts must butt against each other (use skip for the hidden face), never pass through or share a plane`, at: o.kind });
    if (object.cornerMesh) {
        const ct = object.cornerMesh.faces.length;
        if (ct > spec.budget) issues.push({ rule: "budget", message: `the corner model has ${ct} triangles, over the object's budget of ${spec.budget}` });
        for (const o of modelOffenders(`${spec.key}(corner)`, authoredCorner!, object.cornerVolumes ?? [])) issues.push({ rule: "overlap", message: `corner model, ${o.detail}: parts must butt against each other, never pass through or share a plane`, at: o.kind });
        if (object.cornerMesh.vertices.some((v) => v[1] > 0)) issues.push({ rule: "bounds", message: "a corner vertex is below the floor" });
    }
    if (object.mesh.vertices.some((v) => v[1] > 0)) issues.push({ rule: "bounds", message: "a vertex is below the floor" });
    // shape modifiers and wobble move vertices after the part checks: hold the built model to the same envelope
    {
        const env = envelope(spec);
        const cap = heightLimit(loadPack(spec.style), spec.category);
        const out = object.mesh.vertices.filter((v) => v[0] < env.x[0] - TOLERANCE || v[0] > env.x[1] + TOLERANCE || v[2] < env.z[0] - TOLERANCE || v[2] > env.z[1] + TOLERANCE);
        if (out.length) issues.push({ rule: "footprint", message: `${out.length} vertices end up outside the footprint after taper/lean/yaw (x ${env.x.join("..")}, z ${env.z.join("..")}); reduce them` });
        if (object.mesh.vertices.some((v) => -v[1] > cap)) issues.push({ rule: "bounds", message: `the built model is taller than ${cap}` });
    }
    try {
        const back = decodeModelV1(encodeModelV1(object.mesh));
        if (back.faces.length !== tris || back.vertices.length !== object.mesh.vertices.length) issues.push({ rule: "codec", message: "the model does not survive the cache codec round trip" });
    } catch (e) {
        issues.push({ rule: "codec", message: (e as Error).message });
    }
    return { ok: issues.length === 0, issues, object, triangles: tris, warnings: styleLint(spec, object.mesh) };
}

/**
 * The style pack's soft targets (`targets` in the pack JSON, measured on stock OSRS analogues:
 * docs/research/osrs-style-analysis.md) checked on a built model: the area-weighted median lightness, the share of
 * flat-shaded area, the number of distinct colours, and the share of area in axis-aligned faces (boxes everywhere
 * read as "not RuneScape"). Warnings only: a hero piece may break a rule on purpose.
 */
export function styleLint(spec: ObjectSpec, mesh: Mesh): Issue[] {
    const t = loadPack(spec.style).targets;
    if (!t || !mesh.faces.length) return [];
    const out: Issue[] = [];
    const area: number[] = [];
    let axis = 0, flat = 0, total = 0;
    for (const f of mesh.faces) {
        const A = mesh.vertices[f.a], B = mesh.vertices[f.b], C = mesh.vertices[f.c];
        const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], w = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
        const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        const l = Math.hypot(n[0], n[1], n[2]);
        area.push(l / 2);
        total += l / 2;
        if (l && Math.max(...n.map(Math.abs)) / l >= Math.cos((4 * Math.PI) / 180)) axis += l / 2;
        if (f.renderType === 1) flat += l / 2;
    }
    const byL = mesh.faces.map((f, i) => [f.color & 127, area[i]] as const).sort((a, b) => a[0] - b[0]);
    let acc = 0, median = 0;
    for (const [l, a] of byL) if ((acc += a) >= total / 2) { median = l; break; }
    const pctOf = (x: number) => Math.round((x / (total || 1)) * 100);
    if (median < t.lightness[0] || median > t.lightness[1]) out.push({ rule: "style", message: `median colour lightness ${median} is outside the ${spec.style} target ${t.lightness.join("..")} (stock OSRS models are darker than they look: the light brightens them)` });
    if (flat / (total || 1) > t.maxFlatShare) out.push({ rule: "style", message: `${pctOf(flat)}% of the area is flat-shaded; stock models are Gouraud almost everywhere (target at most ${Math.round(t.maxFlatShare * 100)}%): set flat false` });
    const colours = new Set(mesh.faces.map((f) => f.color)).size;
    if (colours > t.maxColours) out.push({ rule: "style", message: `${colours} distinct colours; stock objects use ${t.maxColours} or fewer: merge shades of one material` });
    if (axis / (total || 1) > t.maxAxisShare && spec.placement === "normal") out.push({ rule: "style", message: `${pctOf(axis)}% of the area is in axis-aligned faces (target at most ${Math.round(t.maxAxisShare * 100)}%): use blobs, taper, lean, yaw or wobble so it is not built from clean boxes` });
    return out;
}

// ------------------------------------------------------------------ generated/ storage (spec §6.4 "Storage")

export type Provenance = { model: string; requestId: string; prompt: string; admin: string; date: string; specSha256: string; licence: "CC-BY-4.0" };
export type GeneratedFile = { schema: 1; spec: ObjectSpec; provenance: Provenance };
export type GeneratedIndex = { schema: 1; objects: string[] };

/** The specs of a generated/ directory (default: the registered game's) in index order. */
export function readGenerated(dir: string | null = gameGeneratedDir()): GeneratedFile[] {
    if (!dir) return [];
    const indexFile = path.join(dir, "index.json");
    if (!existsSync(indexFile)) return [];
    const index = JSON.parse(readFileSync(indexFile, "utf8")) as GeneratedIndex;
    return index.objects.map((key) => JSON.parse(readFileSync(path.join(dir, `${key}.json`), "utf8")) as GeneratedFile);
}

/** generated/ as library objects (libraryObjects() places them in the game's order, game.ts). */
export function generatedObjects(dir: string | null = gameGeneratedDir()): LibraryObject[] {
    return readGenerated(dir).map((g) => {
        const v = validateSpec(g.spec);
        if (!v.ok || !v.object) throw new Error(`${dir}/${g.spec.key}.json: ${v.issues.map((i) => i.message).join("; ")}`);
        return Object.assign(v.object, { set: g.spec.style });
    });
}
