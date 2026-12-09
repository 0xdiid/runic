// The object library index the editor draws from (spec §2 "Object library"): world-authoring
// objects/library.ts `libraryIndex()` rows plus floors.ts `floorTypes()`, served at GET /api/library. The
// editor adds a colour per category and treats doors/windows as "openings" when drawing.

import type { VistaRules } from "../../../../packages/world-authoring/src/vista.ts";
import { GROUND_FLOOR } from "../../../../packages/world-authoring/src/floors.ts";
import { Shape } from "../../../../packages/world-authoring/src/loc.ts";
import type { LibraryEntry } from "../../../../packages/world-authoring/src/objects/library.ts";
import { isDecorationShape, isWallShape, OBJECT_CATEGORIES } from "../../../../packages/world-authoring/src/room-model.ts";

/** A palette row (world-authoring `LibraryEntry`) or a generated object's row, which carries only what placing it needs. */
export type LibraryObject = Omit<LibraryEntry, "category" | OptionalField> &
    Partial<Pick<LibraryEntry, OptionalField>> & {
        category: string;
        /** made with Describe it (the game's generated/), not by hand */
        generated?: boolean;
    };
type OptionalField = "walkable" | "height" | "maxHeight" | "triangles" | "note";

export type LibraryFloor = {
    key: string;
    name: string;
    rgb: number;
    kind: "overlay" | "underlay";
    /** no one walks on it (water) */
    blocked?: boolean;
    note?: string;
};

export type Library = {
    objects: LibraryObject[];
    floors: LibraryFloor[];
    /** the default style pack's vista rules (ADR 0016; world-authoring vista.ts), for drawing an exterior room's surroundings */
    vista?: { pack: string; rules: VistaRules };
    /** where the index came from */
    source: string;
};

export { isDecorationShape, isWallShape, Shape };

export const isEdgeShape = (shape: number): boolean => isWallShape(shape) || isDecorationShape(shape);

export function defaultShape(o: LibraryObject): number {
    return o.shapes[0] ?? Shape.NORMAL;
}

export const isWallObject = (o: LibraryObject): boolean => o.shapes.includes(Shape.WALL);
export const isDecorObject = (o: LibraryObject): boolean => o.shapes.some(isDecorationShape);

/** Objects without a `set` are the hand-made prologue objects. */
export const DEFAULT_SET = "office";

/** Display names for sets and categories the library knows; anything else is shown title-cased. */
export const SET_LABELS: Record<string, string> = { office: "Office (prologue)", adventure: "Adventure", grove: "Rainforest grove" };
export const CATEGORY_NAMES: Record<string, string> = {
    nature: "Nature",
    structure: "Structures",
    structures: "Structures",
    prop: "Props",
    props: "Props",
    lighting: "Lighting",
    decoration: "Decoration",
    furniture: "Furniture",
    appliance: "Appliances",
    plant: "Plants",
    "wall-decoration": "On walls",
    wall: "Walls",
    village: "Village",
    skilling: "Skilling",
    ruins: "Ruins",
    tech: "Tech relics",
};
const titleCase = (k: string): string => k.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
export const setLabel = (k: string): string => SET_LABELS[k] ?? titleCase(k);
export const categoryLabel = (k: string): string => CATEGORY_NAMES[k] ?? titleCase(k);
export const setOf = (o: { set?: string }): string => o.set ?? DEFAULT_SET;

/** The object library's category order (the studio's and the in-world build sheet's): the familiar ones first. */
const LIBRARY_ORDER = ["nature", "village", "skilling", "ruins", "tech", "structures", "structure", "props", "prop", "lighting", "decoration", "furniture", "appliance", "plant", "wall-decoration", "wall"];
const libraryRank = (c: string) => (LIBRARY_ORDER.indexOf(c) < 0 ? 99 : LIBRARY_ORDER.indexOf(c));
export const byOrder = (a: string, b: string) => libraryRank(a) - libraryRank(b) || a.localeCompare(b);

export const CATEGORY_COLOURS: Record<string, string> = {
    wall: "#a7adb4",
    "wall-decoration": "#d8b64a",
    furniture: "#c8a27a",
    appliance: "#8c9aa8",
    plant: "#6fae6a",
    nature: "#8fbf5a",
    village: "#d1a05a",
    skilling: "#c0794f",
    ruins: "#9aa09a",
    tech: "#6fc3d8",
};

/** Walls that read as openings on the plan (drawn teal, doors dashed because they are walkable). */
export const OPENING_KEYS = new Set(["glassDoor", "window", "exitDoor"]);
export const OPENING_COLOUR = "#5fb3b3";

export function colourOf(o: LibraryObject | undefined): string {
    if (!o) return "#b48ead";
    if (OPENING_KEYS.has(o.key)) return OPENING_COLOUR;
    return CATEGORY_COLOURS[o.category] ?? "#b48ead";
}

export function categoriesOf(lib: Library): string[] {
    const seen = new Set(lib.objects.map((o) => o.category));
    const order: readonly string[] = OBJECT_CATEGORIES;
    return [...order.filter((c) => seen.has(c)), ...[...seen].filter((c) => !order.includes(c)).sort()];
}

export { GROUND_FLOOR };

/**
 * Floors a room may paint with: every floor but the dusk ground. Underlays are blended ground (meadow, dirt,
 * sand, mud: soft edges in the client), overlays are hard-edged surfaces (carpet, cobble, path, water).
 */
export const paintableFloors = (lib: Library): LibraryFloor[] => lib.floors.filter((f) => f.key !== GROUND_FLOOR);

export type FloorGroup = { id: "surface" | "ground"; label: string; hint: string; floors: LibraryFloor[] };
/** The floor palette grouped by kind: surfaces (overlays) first, then the blended ground (underlays). */
export function floorGroups(lib: Library): FloorGroup[] {
    const floors = paintableFloors(lib);
    return [
        { id: "surface", label: "Surfaces", hint: "hard edges", floors: floors.filter((f) => f.kind === "overlay") },
        { id: "ground", label: "Ground", hint: "blends softly", floors: floors.filter((f) => f.kind === "underlay") },
    ].filter((g) => g.floors.length) as FloorGroup[];
}
export const groundFloors = (lib: Library): LibraryFloor[] => lib.floors.filter((f) => f.kind === "underlay" && f.key !== GROUND_FLOOR);
export const isBlockedFloor = (lib: Library, key: string | undefined): boolean => !!key && lib.floors.some((f) => f.key === key && f.blocked);
/** An object's own walkable (world-authoring libraryIndex: `walkable`, else not solid). */
export const objectWalkable = (o: LibraryObject): boolean => o.walkable ?? !o.solid;
