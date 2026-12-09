import { pushIntent } from "../intents";

/** Turn toward a tile; the server ignores it while the player moves or interacts. */
export function sendFaceTile(tile: { x: number; y: number }): void {
    pushIntent({ kind: "face", x: tile.x | 0, y: tile.y | 0 });
}

/** An admin teleport (a world map click); the server ignores it below admin rank. */
export function sendTeleport(coord: { x: number; y: number; plane: number }): void {
    pushIntent({ kind: "teleport", x: coord.x | 0, y: coord.y | 0, level: coord.plane | 0 });
}
