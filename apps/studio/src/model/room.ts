// The room file as the editor uses it: world-authoring's room model (packages/world-authoring/src/room-model.ts)
// plus the editor's own names and limits: rotations, the lists its controls offer, slug and text rules, the size
// a new room starts at and grows by, and a fresh room.

import type { Chain, Facing, Room } from "../../../../packages/world-authoring/src/room-model.ts";
import type { VistaSpec } from "../../../../packages/world-authoring/src/vista.ts";

export type { Boundary, Chain, Exit, Facing, Outdoor, Placement, Region, Room, Special } from "../../../../packages/world-authoring/src/room-model.ts";
export { EXTERIOR_MAX, INTERIOR_MAX, MAX_HEIGHT_STEP, MIN_SIZE, REGION_SIZE, SAY_MAX, sizeCeiling, SLUG_RE, SPECIAL_KEY_RE, tallPerRoom } from "../../../../packages/world-authoring/src/room-model.ts";

export const FACINGS: Facing[] = ["north", "east", "south", "west"];
export type Rot = Room["placements"][number]["rot"];
export type Status = Room["status"];
export type Light = NonNullable<NonNullable<Room["outdoor"]>["light"]>;
export const LIGHTS: Light[] = ["day", "overcast", "dusk", "night"];
/** An exterior room's generated surroundings (ADR 0016): a seed and a biome per side from the style pack's vista rules. */
export type Vista = VistaSpec;
/** terrain height units: 8 model units (1/16 tile); 15 is one storey */
export const HEIGHT_UNIT = 8;

/** A new room starts this size and grows as you build (ADR 0016). */
export const NEW_ROOM_SIZE = 8;
/** Growth step at an edge, in tiles. */
export const GROW_STEP = 8;

export const tileKey = (x: number, y: number): string => `${x},${y}`;
export const parseTileKey = (k: string): { x: number; y: number } => {
    const [x, y] = k.split(",").map(Number);
    return { x, y };
};

export const EMPTY_CHAIN: Chain = { roomId: null, proposeTx: null, eta: null, liveBlock: null, pin: null };

export function newRoom(slug: string, name: string, w: number, h: number, floor: string, shell: string): Room {
    return {
        schema: 1,
        slug,
        name,
        size: { w, h },
        floor: { default: floor },
        shell,
        placements: [],
        spawn: { x: Math.floor(w / 2), y: Math.floor(h / 2), facing: "north" },
        specials: {},
        narration: { enter: [], look: [] },
        exits: [],
        status: "draft",
        chain: { ...EMPTY_CHAIN },
        notes: "",
    };
}
