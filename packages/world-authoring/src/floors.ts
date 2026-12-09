// Floor types a room file may name (`floor.default`, `floor.tiles`, `outdoor.ground`): the framework's, then the
// game's (game.json `studio.floors`, registered by objects/game.ts). Overlays draw as a flat colour on their tile
// with a hard edge (and can take a cut tile shape, `floor.shapes`); underlays are the ground, and the client blends
// each underlay tile's colour with its neighbours' over a 10 x 10 window (SceneBuilder.blendUnderlays): the soft RS
// edge between a meadow and a worn dirt patch. A narrow underlay (a 1-2 tile path) washes out in that blend, so
// paths are the `path` overlay.
//
// APPEND ONLY, never reorder or remove: the cache ids are this order (the framework's, then the game's), overlays
// and underlays counted separately after the stock cache's last ids (bundle.ts floorIds), and every pinned
// bundle's terrain.bin names them. carpet / dusk / grass are the prologue's three (ids 627 / 233 / 628).
//
// No node imports: game client modules read it for their water floors.

export type FloorType = {
    /** the palette name; `note` is its tooltip */
    name: string;
    kind: "overlay" | "underlay";
    /** 24-bit RGB (the client converts to HSL itself) */
    rgb: number;
    minimapRgb?: number;
    /** no one walks on it: the tiles go into host.json `blocked` and carry the terrain's blocked-floor flag */
    blocked?: boolean;
    /** the client's VFX draws it as water (render/vfx/waterFloors.ts); the cache does not record it */
    water?: boolean;
    note: string;
};

export const FLOOR_TYPES: Readonly<Record<string, FloorType>> = {
    carpet: { name: "Grey carpet", kind: "overlay", rgb: 0x66686c, minimapRgb: 0x4a4c50, note: "grey office carpet" },
    // seen past the walls from a high camera
    dusk: { name: "Dusk (ground)", kind: "underlay", rgb: 0x1c1f28, note: "the dark ground outside every shell" },
    // muted (STYLE.md: no saturated greens)
    grass: { name: "Lawn", kind: "overlay", rgb: 0x4f6b3a, minimapRgb: 0x3b5230, note: "a flat lawn green" },
    // outdoor ground (underlays: blended with their neighbours); muted, mid-light, after STYLE.md
    meadow: { name: "Meadow", kind: "underlay", rgb: 0x52703a, note: "grass ground; blends softly into dirt, sand and mud" },
    dirt: { name: "Dirt", kind: "underlay", rgb: 0x6b5338, note: "bare earth over an area (a worn patch, a field); blended, so use path for a narrow path" },
    sand: { name: "Sand", kind: "underlay", rgb: 0xb59f6e, note: "sand: a beach, a dry riverbed" },
    mud: { name: "Mud", kind: "underlay", rgb: 0x56432f, note: "wet ground at the water's edge" },
    // outdoor surfaces (overlays: hard edges, cut shapes)
    stone: { name: "Flagstones", kind: "overlay", rgb: 0x77767a, minimapRgb: 0x5e5d61, note: "flagstones" },
    cobble: { name: "Cobbles", kind: "overlay", rgb: 0x6e6d70, minimapRgb: 0x56555a, note: "cobbles: a village square, a road" },
    wood: { name: "Planks", kind: "overlay", rgb: 0x7a5a3a, minimapRgb: 0x5e452c, note: "wooden planks: a hut floor, a jetty, a bridge deck" },
    path: { name: "Path", kind: "overlay", rgb: 0x8a7a5c, minimapRgb: 0x6c5f47, note: "a trodden dirt path, hard-edged (cut its edge tiles with floor.shapes)" },
    water: { name: "Water", kind: "overlay", rgb: 0x3d5f78, minimapRgb: 0x2f4a5e, blocked: true, water: true, note: "still water: not walkable" },
};

/** The underlay drawn on every region tile outside a room's bounds. */
export const GROUND_FLOOR = "dusk";
/** The ground drawn around an outdoor room and under its overlay tiles when nothing else is named. */
export const OUTDOOR_GROUND = "meadow";

let gameFloors: Readonly<Record<string, FloorType>> = {};

export function useGameFloors(floors: Readonly<Record<string, FloorType>>): void {
    const clash = Object.keys(floors).filter((k) => k in FLOOR_TYPES);
    if (clash.length) throw new Error(`game floor types clash with the framework's: ${clash.join(", ")}`);
    gameFloors = floors;
}

/** Every floor type in cache id order: the framework's, then the game's. */
export const floorTypes = (): Readonly<Record<string, FloorType>> => ({ ...FLOOR_TYPES, ...gameFloors });

export const isBlockedFloor = (key: string): boolean => floorTypes()[key]?.blocked === true;
