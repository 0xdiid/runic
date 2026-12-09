// Context assembly (spec §6.2). The cached prefix, in a fixed order, byte-identical between requests of one
// style pack:
//   tools (tools.ts, fixed per model family) → system: house rules (docs/assets/AI-RULES.md, pack-neutral),
//   the RS look (docs/assets/STYLE.md, observations of the stock cache), the STYLE PACK (palette, scale,
//   budgets, motifs, do/don't, voice: the game's styles/<pack>.json), the room schema, the library index, the
//   object DSL with the pack's palette, the pack's exemplars, the pack's world brief ← cache breakpoint.
// Each pack is its own cached prefix (two packs → two cache entries per model). Everything that varies (the
// target room, its plan, the neighbours, the branch's generated objects, the admin's words) goes in the user
// turn after the breakpoint.

import { readFileSync } from "node:fs";
import path from "node:path";

import type Anthropic from "@anthropic-ai/sdk";

import { floorTypes } from "../../../../../packages/world-authoring/src/floors.ts";
import { libraryIndex, libraryObjects } from "../../../../../packages/world-authoring/src/objects/library.ts";
import { LIGHTING, MAX_PARTS, MAX_TRIANGLES, type ObjectSpec } from "../../../../../packages/world-authoring/src/objects/dsl.ts";
import type { StylePack } from "../../../../../packages/world-authoring/src/styles.ts";
import type { Room } from "../../../src/model/room.ts";
import { setOf, type Library } from "../../../src/model/library.ts";
import { asciiPlan } from "./translate.ts";

const SHAPE_NAMES: Record<number, string> = { 0: "WALL", 2: "WALL_CORNER", 4: "WALL_DECORATION", 10: "NORMAL", 22: "FLOOR_DECORATION" };

export type ContextFiles = { root: string; rules: string; style: string; schema: string };

const strip = (s: string) => s.replace(/^<!--.*?-->\n/, "");

export function readContextFiles(root: string): ContextFiles {
    const read = (rel: string) => strip(readFileSync(path.join(root, rel), "utf8"));
    return { root, rules: read("apps/studio/docs/assets/AI-RULES.md"), style: read("apps/studio/docs/assets/STYLE.md"), schema: read("packages/world-authoring/schema/room.schema.json") };
}

export function packText(pack: StylePack): string {
    return [
        `# The active style pack: ${pack.name} (\`${pack.id}\`)`,
        pack.description,
        "",
        "Scale and proportions:",
        ...pack.scale.map((s) => `- ${s}`),
        "",
        `Triangle budgets (an object's \`budget\`; ceiling ${pack.maxTriangles}):`,
        ...pack.budgets.map((b) => `- ${b.class}: ${b.min}-${b.max} (${b.examples})`),
        "",
        "Motifs this world is made of:",
        ...pack.motifs.map((m) => `- ${m}`),
        "",
        "Do:",
        ...pack.do.map((m) => `- ${m}`),
        "",
        "Don't:",
        ...pack.dont.map((m) => `- ${m}`),
        "",
        `Floors to use: ${pack.floors.join(", ")}. ${pack.shell ? `New rooms take the shell "${pack.shell}".` : "This pack has no stock wall yet: a new room makes its own boundary (a fence or wall) as one of its newObjects and names it as the shell."}`,
        "",
        ...roomSizeText(pack),
        "",
        `Voice for names, narration and lines: ${pack.voice}`,
        `Every new object sets style: "${pack.id}" and takes colours from this pack's palette.`,
    ].join("\n");
}

/** Room sizing and the vista (ADR 0016), from the pack's `vista` block. */
export function roomSizeText(pack: StylePack): string[] {
    const out = [
        "Room size and surroundings:",
        "- Rooms have no preset size: size a new room to what is asked. A room WITHOUT a vista (indoors, walled, an interior: a chapel, a shop, a cottage, a cellar) is at most 48 x 48 and usually small: a chapel or shop 8-14 a side, a cottage 6-10. An OUTDOOR room WITH a vista may be up to 64 x 64: a clearing or village green 16-24, a forest, riverside or hillside 32-64. Bigger places are several rooms joined by exits.",
        "- An interior ends at its walls (and darkness beyond them), like a building or dungeon.",
    ];
    if (!pack.vista) return [...out, "- This pack has no vista rules: rooms end at their edge (set vista to null)."];
    return [
        ...out,
        "- An exterior room (outdoor, open boundary) gets a VISTA: scenery generated beyond each edge out to the horizon (a treeline, a river, hills), fading into the fog so the world never ends at a hard edge. It is never walkable: the walk stays inside the room, and the vista's own trees, water or slopes are the natural barrier. Give vista.sides one biome per side (seed 0 lets the service choose); for a vista set shell to \"none\" and do not build a fence round the room. Exits still sit on the room's edge, facing out, and a path continues from them into the vista.",
        "- Vista biomes (vista.sides values):",
        ...Object.entries(pack.vista.biomes).map(([k, b]) => `  - ${k}: ${b.name}${b.note ? `, ${b.note}` : ""}`),
        "- Set vista to null for an indoor room.",
    ];
}

export function libraryText(): string {
    const rows = libraryIndex(libraryObjects()).map((e) => `${e.key} | ${e.name} | ${setOf(e)} | ${e.category} | ${e.footprint.w}x${e.footprint.h} | ${e.shapes.map((s) => SHAPE_NAMES[s] ?? s).join("+")} | ${e.solid ? "solid" : "walkable"} | ${e.triangles}/${e.budget} | ${e.note}`);
    const floors = Object.entries(floorTypes()).map(([k, f]) => `${k} (${f.kind}): ${f.note}`);
    return [
        "# The object library",
        "An object's set is its style pack, or a set of the game's own. Use objects of the active style pack; objects of another pack only when the request asks for them.",
        "key | name | set | category | footprint (w x h at rotation 0) | shapes | walking | triangles/budget | note",
        ...rows,
        "",
        "Floors (overlays can be painted; the underlay is the ground outside every room):",
        ...floors.map((f) => `- ${f}`),
    ].join("\n");
}

export function dslText(pack: StylePack): string {
    const palette = Object.entries(pack.palette).map(([k, v]) => `${k}=hsl(${v.join(",")})`);
    return [
        "# The object DSL (ObjectSpec)",
        "A new object is data: a list of primitive parts the service turns into a low-poly mesh. Units are 1/128 tile;",
        "x east, z north, y UP from the floor (0). A footprint of w x h tiles spans x -64w..64w and z -64h..64h around",
        `its centre; parts may reach 2 units past it, no more. The front of furniture faces -z (south). Height stays`,
        `within ${pack.maxHeight}${pack.tall ? ` (${pack.tall.categories.join(", ")} objects may reach ${pack.tall.maxHeight}: tall trees, masts, towers)` : ""}${pack.maxHeight > 240 ? " (over 240 only for things tall in life, such as trees; an object over 240 keeps to 200 triangles)" : ""}. Walls and fences (placement wall) sit inside the tile on its WEST edge: x from -64 to at most`,
        "-40, z -64..64. Wall decorations hang from the wall's inner face: x from -52 inward to at most 0.",
        "",
        "Parts:",
        "- box: an axis-aligned block min..max. faces[] recolours single faces (top, bottom, px, nx, pz, nz).",
        "- bevelBox: a box whose top edge is chamfered by `bevel` (cushions, rounded lids).",
        "- wallPrism: a wall slab on the west edge, x min..max thick, from z -64 to max z (walls only).",
        "- pane: a flat quad (min = max on one axis) seen from both sides: glass, leaves, cloth, paper.",
        "- cylinder / cone: vertical, centred at [x, z], from yMin to yMax; segments 4..12 (fewer is cheaper:",
        "  each segment costs 2 side triangles and 1 cap triangle). A cone has radiusTop 0.",
        "- cylinderX / cylinderZ: a HORIZONTAL cylinder filling the box min..max, its axis along x or z (wheels, logs,",
        "  rails, pipes, barrels on their side, boats' hulls). Set dir \"\" and segments 4..12; top is the end-cap",
        "  colour; skip may hold only its end caps (px/nx for cylinderX, pz/nz for cylinderZ) where it butts a part.",
        "  A wheel is a cylinderX 8-24 thick across x (axis x) at the side of a cart; its cross-section is the",
        "  ellipse inscribed in the box's y and z extents, so a round wheel has equal y and z extents.",
        "- wedge: a ramp filling min..max that rises toward `dir` (px, nx, pz or nz): floor level on the opposite",
        "  side, full height on the dir side (gangways, roof slopes, steps, a lean-to). colour is the sides and back,",
        "  top the slope; 8 triangles; skip takes top, bottom or a world side. Set segments 0.",
        "- blob: an organic lump inscribed in min..max (foliage canopies, bushes, rocks, boulders, hay heaps, sacks):",
        "  segments 5..12 around (5-6 a faceted rock, 7-8 a canopy), lumpy 0..0.4 pushes each vertex in or out from the",
        "  object's seed; seated (or min y 0) sits on a flat base, otherwise it closes underneath (a canopy around a trunk).",
        "  top colours the upper half. Blobs may sink into other parts: a canopy swallows the trunk's top, rocks pile up.",
        "- shape (on every part): {taper, lean: [x, z], yaw} reshapes the part: taper 0..2 is the top extent over the",
        "  bottom (0.6 a tapering post or trunk), lean shifts the top (a leaning post, splayed legs), yaw turns it -45..45",
        "  degrees (a crate set down askew). {taper: 1, lean: [0, 0], yaw: 0} for none. A reshaped part may sink in.",
        "- wobble and seed (fields of the object): wobble 0..6 moves every vertex up to that many units from a hash of",
        "  its position and seed, so hand-made things are never ruler-straight (2-4 for the adventure pack).",
        "- corner (a field of the object, not a part): for a WALL object, the parts of its mitred corner model, drawn",
        "  when the wall is placed with shape 2 (WALL_CORNER) as two halves that meet on the diagonal z = x. Use",
        "  wallPrism parts there (they are mitred at the -z end); a corner usually has a post or the same slab and",
        "  rails as the straight model. Leave [] for a wall that has no corner model. Both models count against budget.",
        "",
        "Construction rules (checked; a failing object comes back to you with the errors):",
        "- Boxes, cylinders and wedges touch but never pass through each other, and no two faces share a plane where",
        "  they overlap (blobs and reshaped parts are exempt from the pass-through rule, not from the shared plane).",
        "  Stack parts exactly (a top at y 84 sits on legs ending at y 84) and list the touching face in skip.",
        "- Anything resting on a surface omits its bottom (skip: [\"bottom\"]); a bottom on the floor is dropped",
        "  automatically. Round parts have no bottom cap. Bounding boxes of round parts count as their volume.",
        "- Decals (planks, bands, doors, windows, labels) are insets: cells of the face they are on, never a thin",
        "  box on top. Inset u/v are the face's own axes: x faces (u,v) = (z,y); z faces (x,y); the top (x,z).",
        `- Triangles: at most \`budget\`, at most ${Math.min(MAX_TRIANGLES, pack.maxTriangles)}; at most ${MAX_PARTS} parts. A box is 12 triangles minus 2 per skipped face, plus 2 per inset cell.`,
        `- Colours: a palette name below, or "hsl(h,s,l)" with h 0..63, s ${pack.ranges.s.join("..")}, l ${pack.ranges.l.join("..")}.`,
        `- lighting: ${Object.entries(pack.lighting)
            .map(([mode, use]) => {
                const l = LIGHTING[mode as keyof typeof LIGHTING];
                return `${mode} (${l ? `ambient ${l.ambient}, contrast ${l.contrast}: ` : ""}${use})`;
            })
            .join(", ")}.`,
        ...(pack.targets
            ? [`- Style targets (warnings, measured on stock OSRS objects): median colour lightness ${pack.targets.lightness.join("..")}, at most ${pack.targets.maxColours} colours, at most ${Math.round(pack.targets.maxFlatShare * 100)}% flat-shaded area, at most ${Math.round(pack.targets.maxAxisShare * 100)}% of the area in axis-aligned faces.`]
            : []),
        ...(pack.ramps ? [`- Material ramps (darkest first): ${Object.entries(pack.ramps).map(([k, v]) => `${k} ${v.join("/")}`).join("; ")}.`] : []),
        "",
        `Palette of the ${pack.id} pack (name=hsl(h,s,l)):`,
        palette.join(" "),
    ].join("\n");
}

export function exemplarText(pack: StylePack): string {
    return [`# Exemplars in the ${pack.id} pack`, ...pack.exemplars.map((e) => "```json\n" + JSON.stringify(e) + "\n```")].join("\n");
}

export function briefText(pack: StylePack, root: string): string {
    const body = [pack.brief.file ? strip(readFileSync(path.join(root, pack.brief.file), "utf8")) : "", pack.brief.text ?? ""].filter(Boolean).join("\n\n");
    return `# World brief (${pack.brief.file ?? `${pack.id} pack`})\n\n${body}`;
}

/** The system blocks for a pack; the last one carries the cache breakpoint. */
export function systemBlocks(files: ContextFiles, pack: StylePack): Anthropic.Beta.BetaTextBlockParam[] {
    const blocks = [
        files.rules,
        "# The RS look (docs/assets/STYLE.md: observations of the stock cache; the style pack below overrides its palette)\n\n" + files.style,
        packText(pack),
        "# Room file schema (rooms/schema/room.schema.json)\n\n```json\n" + files.schema.trim() + "\n```",
        libraryText(),
        dslText(pack),
        exemplarText(pack),
        briefText(pack, files.root),
    ];
    return blocks.map((text, i) => (i === blocks.length - 1 ? { type: "text", text, cache_control: { type: "ephemeral" } } : { type: "text", text }));
}

const compactRoom = (r: Room): string => {
    const { status: _s, chain: _c, notes: _n, region: _r, ...rest } = r;
    return JSON.stringify(rest);
};

export type RequestContext = {
    kind: "changes" | "room" | "object";
    pack: string;
    prompt: string;
    room?: Room;
    lib: Library;
    neighbours: Room[];
    branchObjects: ObjectSpec[];
};

/** The per-request user turn (after the cache breakpoint). The <room> block is what the fake provider reads. */
export function requestText(c: RequestContext): string {
    const parts: string[] = [];
    if (c.kind === "changes" && c.room) {
        parts.push(`KIND: changes. Change the room "${c.room.name}" (slug ${c.room.slug}, ${c.room.size.w} x ${c.room.size.h} tiles). Finish by calling submit_changes.`);
        parts.push("<room>\n" + compactRoom(c.room) + "\n</room>");
        parts.push("Plan (north up; # solid furniture, + perimeter, S spawn, . free):\n" + asciiPlan(c.room, c.lib));
    } else if (c.kind === "room") {
        parts.push("KIND: room. Make a new room, sized to the request (see Room size and surroundings); an outdoor place gets a vista. Finish by calling submit_room.");
        if (c.room) parts.push(`The admin is looking at "${c.room.name}" (${c.room.slug}) right now.`);
    } else {
        parts.push("KIND: object. Make a new object for the library: three distinct variants, A, B and C, each its own submit_object call in one turn.");
        if (c.room) parts.push(`It is for the room "${c.room.name}" (${c.room.slug}).`);
    }
    parts.push(`STYLE PACK: ${c.pack}. New objects set style "${c.pack}".`);
    if (c.neighbours.length) parts.push("Other rooms: " + c.neighbours.map((r) => `${r.slug} "${r.name}" ${r.size.w}x${r.size.h}`).join("; "));
    if (c.branchObjects.length) parts.push("Objects generated on this room's draft (usable like library objects):\n" + c.branchObjects.map((o) => `${o.key} | ${o.name} | ${o.style} | ${o.category} | ${o.footprint.w}x${o.footprint.h} | ${o.placement} | ${o.solid ? "solid" : "walkable"} | ${o.note}`).join("\n"));
    parts.push("<request>\n" + c.prompt.trim() + "\n</request>");
    return parts.join("\n\n");
}

/** Rough token count of text (bytes / 3.5, the spec §6.2 rule of thumb). */
export const estimateTokens = (s: string): number => Math.ceil(Buffer.byteLength(s, "utf8") / 3.5);
