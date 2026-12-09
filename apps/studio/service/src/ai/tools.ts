// The three tools (spec §6.3). They are plain, not strict: as strict tools the DSL's grammar was too large for
// the API ("The compiled grammar is too large"). The schemas still mark every field required and every object
// closed, and `conform` fills whatever the model leaves out with the field's default (the `default` keyword,
// else 0, "", false, [] or the first enum value), so the service can rely on every field being present. Ranges
// the schema cannot say are checked afterwards (validate.ts, dsl.ts semanticIssues, the real `check`) and handed
// back to the model as a tool error. The tool list and its order never change between requests, so the cached
// prefix (tools → system) is shared by every request of one model.

import type Anthropic from "@anthropic-ai/sdk";

import { LIGHTING, type ObjectSpec } from "../../../../../packages/world-authoring/src/objects/dsl.ts";
import { OBJECT_CATEGORIES } from "../../../../../packages/world-authoring/src/room-model.ts";
import { packIds } from "../../../../../packages/world-authoring/src/styles.ts";
import { loadVistaRules } from "../../../../../packages/world-authoring/src/vista-build.ts";

/** The vista biomes the default vista pack offers (ADR 0016, vista-build.ts), read from its `vista` block. */
export const vistaBiomes = (): string[] => Object.keys(loadVistaRules()?.biomes ?? {}).sort();

type Schema = Record<string, unknown>;
const obj = (properties: Record<string, Schema>, description?: string): Schema => ({ type: "object", ...(description ? { description } : {}), properties, required: Object.keys(properties), additionalProperties: false });
const int = (description?: string): Schema => ({ type: "integer", ...(description ? { description } : {}) });
const num = (description?: string): Schema => ({ type: "number", ...(description ? { description } : {}) });
const str = (description?: string): Schema => ({ type: "string", ...(description ? { description } : {}) });
const bool = (description?: string): Schema => ({ type: "boolean", ...(description ? { description } : {}) });
const arr = (items: Schema, description?: string): Schema => ({ type: "array", ...(description ? { description } : {}), items });
const en = (values: Array<string | number>, description?: string): Schema => ({ enum: values, ...(description ? { description } : {}) });

const FACES = ["top", "bottom", "px", "nx", "pz", "nz"];
const colour = str("a palette name of the active style pack (listed in the system prompt) or \"hsl(h,s,l)\" within the pack's ranges");
const triple = arr(num(), "[x, y, z] in 1/128 tile, y up from the floor");

/** DSL v3 shape modifiers, on every part kind */
const SHAPE = obj(
    {
        taper: { ...num("top extent / bottom extent, 0..2: 1 straight, 0.6 a tapering post or trunk, 1.3 a flaring bucket"), default: 1 },
        lean: arr(num(), "[x, z] units the top shifts, within 64: a leaning post, a splayed leg; [0, 0] for none"),
        yaw: num("degrees turned about the vertical axis, -45..45: a crate set down askew; 0 for none"),
    },
    "reshapes this part's own vertices; {taper: 1, lean: [0, 0], yaw: 0} leaves it as is. A reshaped part may sink into its neighbours.",
);
SHAPE.default = { taper: 1, lean: [0, 0], yaw: 0 };

/** one primitive part: a block, a vertical round part, an oriented part (horizontal cylinder, wedge) or a blob */
const PART: Schema = {
    anyOf: [
        obj(
            {
                prim: en(["box", "bevelBox", "wallPrism", "pane"]),
                min: triple,
                max: triple,
                bevel: num("bevelBox chamfer, else 0"),
                colour,
                faces: arr(obj({ face: en(FACES), colour }), "per-face colour overrides, usually []"),
                skip: arr(en(FACES), "faces that butt another part; the bottom on the floor is dropped automatically"),
                insets: arr(obj({ face: en(["top", "px", "nx", "pz", "nz"]), u0: num(), u1: num(), v0: num(), v1: num(), colour }), "decals as cells of a face: on x faces (u,v) = (z,y), on z faces (x,y), on top (x,z)"),
                flat: bool("flat shading (hard edges); false (Gouraud) for almost everything"),
                alpha: int("0 opaque .. 200 mostly transparent"),
                shape: SHAPE,
            },
            "an axis-aligned block; a pane is flat on one axis (min = max) and visible from both sides",
        ),
        obj(
            {
                prim: en(["cylinder", "cone"]),
                centre: arr(num(), "[x, z] of the vertical axis"),
                yMin: num(),
                yMax: num(),
                radius: num("bottom radius"),
                radiusTop: num("cylinder top radius (= radius when straight); 0 for a cone"),
                segments: { ...en([4, 5, 6, 8, 10, 12]), default: 8 },
                colour,
                top: str("cap colour, or \"\" for the side colour"),
                flat: bool(),
                alpha: int(),
                shape: SHAPE,
            },
            "a vertical cylinder or cone",
        ),
        obj(
            {
                prim: en(["cylinderX", "cylinderZ", "wedge"]),
                min: triple,
                max: triple,
                dir: en(["", "px", "nx", "pz", "nz"], "wedge: the side it rises toward; cylinders: \"\""),
                segments: en([0, 4, 5, 6, 8, 10, 12], "cylinders: corners round; wedge: 0"),
                colour,
                top: str("cylinders: end-cap colour; wedge: slope colour; \"\" for the main colour"),
                skip: arr(en(FACES), "faces that butt another part (cylinders: only their end caps px/nx or pz/nz)"),
                flat: bool(),
                alpha: int(),
                shape: SHAPE,
            },
            "an oriented part filling min..max: cylinderX/cylinderZ is a horizontal cylinder along x or z (wheels, logs, rails, barrels on their side); wedge is a ramp",
        ),
        obj(
            {
                prim: en(["blob"]),
                min: triple,
                max: triple,
                segments: { ...en([5, 6, 7, 8, 10, 12], "around; 5-6 a faceted rock, 7-8 a canopy or bush"), default: 7 },
                lumpy: { ...num("0..0.4: how far each vertex is pushed in or out (0.15 a canopy, 0.25-0.35 a rock)"), default: 0.15 },
                seated: { ...bool("sits on a flat base (always when min y is 0); false closes it underneath, e.g. a canopy around a trunk"), default: true },
                colour,
                top: str("upper-half colour (moss, sunlit leaves), or \"\" for colour"),
                flat: bool(),
                alpha: int(),
                shape: SHAPE,
            },
            "an organic lump inscribed in min..max: foliage canopies, bushes, rocks, boulders, hay heaps, sacks; may sink into other parts",
        ),
    ],
};

/** ObjectSpec (world-authoring objects/dsl.ts) as a schema; its styles are the game's packs. */
const objectSpec = (): Schema => obj({
    key: str("new camelCase library key, 3..32 characters, not already in the library, e.g. stoneWell"),
    style: en(packIds(), "the active style pack named in the request"),
    name: str("what players see, at most 32 characters"),
    category: en([...OBJECT_CATEGORIES], "nature: trees, rocks, bushes, flowers; village: fences, wells, stalls; skilling: stations and ore; ruins; tech: adopted relics"),
    footprint: obj({ w: en([1, 2, 3], "tiles east-west at rotation 0"), h: en([1, 2, 3], "tiles north-south") }),
    placement: en(["normal", "wall", "wallDecoration"], "normal: stands on tiles; wall: a wall piece on the tile's west edge; wallDecoration: hangs on a wall"),
    solid: bool("blocks walking"),
    interactive: bool("clickable (Look at)"),
    actions: arr(str(), "at most 3, e.g. [\"Look at\"]"),
    lighting: en(Object.keys(LIGHTING), "adventure: natural for most things, foliage for trees, bushes and plants, glow for fire and rune light; the office pack: office, bright for white/glass things, glow for lit signs and lights"),
    budget: int("triangle budget for this class (STYLE.md §2), at most 400"),
    note: str("one line for the provenance file, at most 120 characters"),
    parts: arr(PART, "at most 40 primitive parts; boxes, cylinders and wedges touch but never pass through each other (blobs and reshaped parts may sink in)"),
    corner: arr(PART, "wall placement only: the parts of the mitred corner model (wallPrism parts are mitred at their -z end), else []"),
    wobble: num("0..6 units of seeded per-vertex irregularity (2-4 for hand-made things, 0 for the office); vertices on the floor and the footprint edge stay put"),
    seed: int("any integer; changes the wobble and the blobs' lumps (same seed, same shape)"),
});

const PLACEMENT = obj({
    object: str("a library key, or the key of one of newObjects"),
    x: int("tile x, 0 = west"),
    y: int("tile y, 0 = south"),
    rot: en([0, 1, 2, 3], "furniture front faces south at 0, west 1, north 2, east 3; walls: 0 west edge, 1 north, 2 east, 3 south"),
    shape: { ...int("-1 for the object's default; 2 = WALL_CORNER for a wall corner piece"), default: -1 },
});
const TILE_REF = obj({ object: str("the key of the placement as it is in the room"), x: int(), y: int() });

const OP = {
    anyOf: [
        obj({ type: { const: "place" }, placement: PLACEMENT }),
        obj({ type: { const: "remove" }, at: TILE_REF }),
        obj({ type: { const: "move" }, at: TILE_REF, x: int(), y: int() }),
        obj({ type: { const: "rotate" }, at: TILE_REF, rot: en([0, 1, 2, 3]) }),
        obj({ type: { const: "setSpecial" }, key: str("special id, letters/digits"), x: int(), y: int(), say: str("what clicking the object at x,y says (≤ 200 characters); \"\" removes the special") }),
        obj({ type: { const: "setNarration" }, enter: arr(str(), "lines on entering, at most 4"), look: arr(str(), "lines for `look`") }),
        obj({ type: { const: "setFloor" }, tiles: arr(str(), "tile keys \"x,y\""), floor: str("a floor key, or \"\" for the room default") }),
        obj({ type: { const: "setSpawn" }, x: int(), y: int(), facing: en(["north", "east", "south", "west"]) }),
    ],
};

const PROPOSAL_HEAD = {
    feasible: { ...bool("false when the request cannot fit or be done in this room; then ops is [] and reason says why in one plain sentence"), default: true },
    reason: str("why it cannot be done (when feasible is false), else \"\""),
    suggestion: str("a smaller request that would fit (when feasible is false), else \"\""),
    title: str("a short title for the proposal card, at most 60 characters"),
    summary: str("one or two plain sentences, at most 240 characters"),
};

const submitChanges = (): Anthropic.Beta.BetaTool => ({
    name: "submit_changes",
    description:
        "Submit the edit to the CURRENT room as a list of operations. Call this to finish a 'change this room' request (call it again with corrections when the service reports check errors). Placements refer to tiles of this room; remove/move/rotate name an existing placement by its object key and tile. newObjects are objects made for this request in the object DSL; place them by key.",
    input_schema: obj({ ...PROPOSAL_HEAD, ops: arr(OP, "at most 80 operations, applied in order"), newObjects: arr(objectSpec(), "at most 3 objects made for this request, usually []") }) as Anthropic.Beta.BetaTool.InputSchema,
});

export const submitRoom = (): Anthropic.Beta.BetaTool => ({
    name: "submit_room",
    description:
        "Submit a whole NEW room as a room.json draft. Call this to finish a 'make a new room' request (again with corrections when the service reports check errors). The service owns region, status and chain; the shell wall is drawn on every perimeter tile without a wall of its own.",
    input_schema: obj({
        ...PROPOSAL_HEAD,
        slug: str("lowercase letters, digits and dashes, 2..32 characters, a new room id"),
        name: str("at most 40 characters"),
        size: obj(
            { w: int("tiles east-west"), h: int("tiles north-south") },
            "sized to the request, not a preset: a room WITHOUT a vista (indoors, walled) is 3..48 a side, an outdoor room WITH a vista up to 64. A chapel or shop 8-14, a cottage 6-10, a clearing or village green 16-24, a forest, riverside or hillside 32-64",
        ),
        vista: {
            ...obj(
                {
                    sides: obj(Object.fromEntries(["north", "east", "south", "west"].map((f) => [f, en(vistaBiomes(), `the biome seen beyond the ${f} edge`)])), "a biome per side, from the pack's vista biomes"),
                    seed: int("0 lets the service choose; another number re-rolls the scenery"),
                },
                "an OUTDOOR room's surroundings: generated scenery beyond its edge out to the horizon, never walkable. null for an indoor room. A vista makes the room outdoor with an open boundary.",
            ),
            default: null,
        },
        floorDefault: str("a floor key"),
        floorTiles: arr(obj({ tile: str("\"x,y\""), floor: str() }), "tiles with another floor, usually []"),
        shell: str("the wall object drawn around the room, usually drywall"),
        placements: arr(PLACEMENT, "at most 400"),
        spawn: obj({ x: int(), y: int(), facing: en(["north", "east", "south", "west"]) }),
        specials: arr(obj({ key: str(), x: int(), y: int(), say: str() }), "lines for clicking an object, on that object's tile"),
        narration: obj({ enter: arr(str()), look: arr(str()) }),
        exits: arr(obj({ name: str(), x: int(), y: int(), facing: en(["north", "east", "south", "west"]), to: str("an existing room slug") }), "usually []: doors to other rooms are added when publishing"),
        newObjects: arr(objectSpec(), "at most 4 objects made for this room, usually []"),
    }) as Anthropic.Beta.BetaTool.InputSchema,
});

const submitObject = (): Anthropic.Beta.BetaTool => ({
    name: "submit_object",
    description:
        "Submit ONE variant of a new object in the object DSL. For a new-object request call it three times in the same turn, variant A, B and C, each a distinct take on the request. To fix or improve a variant after the service's checks or renders, call it again with the same variant letter.",
    input_schema: obj({ variant: en(["A", "B", "C"]), spec: objectSpec() }) as Anthropic.Beta.BetaTool.InputSchema,
});

/** The tool lists, fixed per model family so the cached prefix is shared. */
export const roomTools = (): Anthropic.Beta.BetaTool[] => [submitChanges(), submitRoom()];
export const objectTools = (): Anthropic.Beta.BetaTool[] => [submitObject()];

// ------------------------------------------------------------------ conforming the model's input

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The anyOf branch for `v`: the one whose `prim`/`type` discriminator admits v's value, else the first. */
function branchFor(branches: Schema[], v: unknown): Schema {
    if (isObj(v)) {
        for (const b of branches) {
            const props = b.properties as Record<string, Schema>;
            const d = props.prim ?? props.type;
            const key = props.prim ? "prim" : "type";
            if (!d) continue;
            const admitted = "const" in d ? [d.const] : ((d.enum as unknown[]) ?? []);
            if (admitted.includes(v[key])) return b;
        }
    }
    return branches[0];
}

/** Fills what the model left out with each field's default, recursively; unknown keys are dropped and a
 *  value of the wrong type is replaced by the default. Values of the right type are never changed, so the
 *  validators still see (and report) out-of-range input. */
export function conform(schema: Schema, v: unknown): unknown {
    if (Array.isArray(schema.anyOf)) {
        const b = branchFor(schema.anyOf as Schema[], v);
        const out = conform(b, v) as Record<string, unknown>;
        // a round part's top radius defaults to its bottom radius (straight), not 0 (a cone)
        if (out.prim === "cylinder" && !(isObj(v) && typeof v.radiusTop === "number")) out.radiusTop = out.radius;
        if (out.prim === "cone" && !(isObj(v) && typeof v.radiusTop === "number")) out.radiusTop = 0;
        // an oriented part: cylinders default to 8 corners, a wedge has none
        if ((out.prim === "cylinderX" || out.prim === "cylinderZ") && !(isObj(v) && typeof v.segments === "number")) out.segments = 8;
        return out;
    }
    const fallback = (): unknown => {
        if ("default" in schema) return clone(schema.default);
        if ("const" in schema) return schema.const;
        if (Array.isArray(schema.enum)) return schema.enum[0];
        switch (schema.type) {
            case "object": return conform(schema, {});
            case "array": return [];
            case "string": return "";
            case "boolean": return false;
            default: return 0;
        }
    };
    if (v === undefined || v === null) return fallback();
    if ("const" in schema) return schema.const;
    if (Array.isArray(schema.enum)) return (schema.enum as unknown[]).includes(v) ? v : fallback();
    switch (schema.type) {
        case "object": {
            if (!isObj(v)) return fallback();
            const props = schema.properties as Record<string, Schema>;
            return Object.fromEntries(Object.entries(props).map(([k, s]) => [k, conform(s, v[k])]));
        }
        case "array":
            return Array.isArray(v) ? v.map((x) => conform(schema.items as Schema, x)) : fallback();
        case "string":
            return typeof v === "string" ? v : fallback();
        case "boolean":
            return typeof v === "boolean" ? v : fallback();
        case "integer":
        case "number": {
            const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
            return typeof n === "number" && Number.isFinite(n) ? n : fallback();
        }
        default:
            return v;
    }
}

/** The model's tool input, conformed to the named tool's schema (unknown tools pass through). */
export function conformInput(tool: string, input: unknown): unknown {
    const schema = [...roomTools(), ...objectTools()].find((t) => t.name === tool)?.input_schema as Schema | undefined;
    return schema ? conform(schema, input) : input;
}

// ------------------------------------------------------------------ the inputs as TypeScript

export type AiPlacement = { object: string; x: number; y: number; rot: number; shape: number };
export type AiTileRef = { object: string; x: number; y: number };
export type AiOp =
    | { type: "place"; placement: AiPlacement }
    | { type: "remove"; at: AiTileRef }
    | { type: "move"; at: AiTileRef; x: number; y: number }
    | { type: "rotate"; at: AiTileRef; rot: number }
    | { type: "setSpecial"; key: string; x: number; y: number; say: string }
    | { type: "setNarration"; enter: string[]; look: string[] }
    | { type: "setFloor"; tiles: string[]; floor: string }
    | { type: "setSpawn"; x: number; y: number; facing: "north" | "east" | "south" | "west" };

type Head = { feasible: boolean; reason: string; suggestion: string; title: string; summary: string };
export type SubmitChanges = Head & { ops: AiOp[]; newObjects: ObjectSpec[] };
export type SubmitRoom = Head & {
    slug: string;
    name: string;
    size: { w: number; h: number };
    /** null: no vista (an indoor or plain room) */
    vista: { sides: { north: string; east: string; south: string; west: string }; seed: number } | null;
    floorDefault: string;
    floorTiles: Array<{ tile: string; floor: string }>;
    shell: string;
    placements: AiPlacement[];
    spawn: { x: number; y: number; facing: "north" | "east" | "south" | "west" };
    specials: Array<{ key: string; x: number; y: number; say: string }>;
    narration: { enter: string[]; look: string[] };
    exits: Array<{ name: string; x: number; y: number; facing: "north" | "east" | "south" | "west"; to: string }>;
    newObjects: ObjectSpec[];
};
export type SubmitObject = { variant: "A" | "B" | "C"; spec: ObjectSpec };
