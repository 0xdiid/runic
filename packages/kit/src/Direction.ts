/** OSRS coordinates: North = +Y, South = -Y, East = +X, West = -X. */

/** OSRS movement direction codes. */
export enum MovementDirection {
    SouthWest = 0,
    South = 1,
    SouthEast = 2,
    West = 3,
    East = 4,
    NorthWest = 5,
    North = 6,
    NorthEast = 7,
}

const DIR_TO_DELTA: ReadonlyArray<{ dx: number; dy: number }> = [
    { dx: -1, dy: -1 }, // SouthWest (south = -Y)
    { dx: 0, dy: -1 }, // South
    { dx: 1, dy: -1 }, // SouthEast
    { dx: -1, dy: 0 }, // West
    { dx: 1, dy: 0 }, // East
    { dx: -1, dy: 1 }, // NorthWest (north = +Y)
    { dx: 0, dy: 1 }, // North
    { dx: 1, dy: 1 }, // NorthEast
];

const DELTA_TO_DIR = new Map<string, MovementDirection>([
    ["-1,-1", MovementDirection.SouthWest],
    ["0,-1", MovementDirection.South],
    ["1,-1", MovementDirection.SouthEast],
    ["-1,0", MovementDirection.West],
    ["1,0", MovementDirection.East],
    ["-1,1", MovementDirection.NorthWest],
    ["0,1", MovementDirection.North],
    ["1,1", MovementDirection.NorthEast],
]);

export function directionToDelta(direction: MovementDirection): { dx: number; dy: number } {
    return DIR_TO_DELTA[direction] ?? { dx: 0, dy: 0 };
}

/**
 * Converts a tile delta (-1..1) pair to an OSRS movement direction, or undefined if zero.
 */
export function deltaToDirection(dx: number, dy: number): MovementDirection | undefined {
    const key = `${dx | 0},${dy | 0}`;
    return DELTA_TO_DIR.get(key);
}

/**
 * OSRS `orientationAnglesByDirection`, indexed by MovementDirection.
 * Angle basis used throughout this project:
 * South=0, SouthWest=256, West=512, NorthWest=768, North=1024, NorthEast=1280, East=1536, SouthEast=1792.
 */
export const DIRECTION_TO_ORIENTATION: ReadonlyArray<number> = [
    256, 0, 1792, 512, 1536, 768, 1024, 1280,
];

/**
 * Converts a direction into a 0..2047 orientation value compatible with client rotation logic.
 */
export function directionToOrientation(direction: MovementDirection): number {
    return DIRECTION_TO_ORIENTATION[direction] ?? 0;
}

// Lookup table: 4-bit run direction code -> delta
// Used for player sync when decoding running movement
const RUN_CODE_DATA: ReadonlyArray<{ dx: number; dy: number }> = [
    { dx: -2, dy: -2 }, // 0
    { dx: -1, dy: -2 }, // 1
    { dx: 0, dy: -2 }, // 2
    { dx: 1, dy: -2 }, // 3
    { dx: 2, dy: -2 }, // 4
    { dx: -2, dy: -1 }, // 5
    { dx: 2, dy: -1 }, // 6
    { dx: -2, dy: 0 }, // 7
    { dx: 2, dy: 0 }, // 8
    { dx: -2, dy: 1 }, // 9
    { dx: 2, dy: 1 }, // 10
    { dx: -2, dy: 2 }, // 11
    { dx: -1, dy: 2 }, // 12
    { dx: 0, dy: 2 }, // 13
    { dx: 1, dy: 2 }, // 14
    { dx: 2, dy: 2 }, // 15
];

/**
 * Converts a 4-bit run direction code to a combined run delta.
 * Returns undefined if the code is out of range.
 */
export function runDirectionToDelta(code: number): { dx: number; dy: number } | undefined {
    const data = RUN_CODE_DATA[code & 0xf];
    return data ? { ...data } : undefined;
}
