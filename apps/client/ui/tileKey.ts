/** Tile coordinates packed as the client's tile highlights pack them: plane << 28 | x << 14 | y. */
export function packTile(plane: number, x: number, y: number): number {
    return (((plane & 3) << 28) | ((x & 0x3fff) << 14) | (y & 0x3fff)) | 0;
}

/** Tiles where overhead chat draws smaller (a quiet nook). Set by a game's UI; read by the overhead text overlay. */
export type QuietTiles = ReadonlySet<number>;

export const QUIET_TEXT_SCALE = 0.7;

/** The size factor for overhead text at a world position in tiles (fractional), 1 outside quiet tiles. */
export function quietTextScale(quiet: QuietTiles | undefined, worldX: number, worldZ: number, plane: number): number {
    if (!quiet || quiet.size === 0) return 1;
    return quiet.has(packTile(plane, Math.floor(worldX), Math.floor(worldZ))) ? QUIET_TEXT_SCALE : 1;
}
