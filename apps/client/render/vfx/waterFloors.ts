/**
 * Authored water floors (Phase 3, RENDERER-VFX-AUDIT.md E6). A game's water floors (ClientGameData `waterFloorRgb`)
 * are flat-colour overlays with no texture, so the stock water branch (a texture with the water material flag AND a set water bit in
 * the per-square water mask) never sees them. Rather than give them a water texture id in the cache, which would
 * change what the stock path draws with fx off, the render-data worker tags them in the water mask itself, in a range
 * of the alpha byte the stock shader reads as "not water, depth 0":
 *
 *   stock:    alpha >= 0x80       water, depth = alpha - 0x80 (7 bits)
 *   authored: alpha 1..0x7f       authored water, edge distance level = (alpha - 1) / 8, 1 = a tile touching land
 *   neither:  alpha 0
 *
 * main.frag's `waterMaskWaterBit` is `step(0.5, a)` and `waterMaskDepth` is `max(a * 255 - 128, 0) / 127`, so a value
 * below 0x80 gives 0 for both: the stock shader is blind to it, and only fx-water.glsl (under #ifdef VFX) reads it.
 *
 * Pure TS, Node-loadable (also imported by the render-data worker).
 */

import { clientData } from "@runic/game-client/data";

const waterRgb: readonly number[] = clientData.waterFloorRgb ?? [];

export const AUTHORED_WATER_ALPHA_STEP = 8;
export const AUTHORED_WATER_MAX_LEVEL = 15;

export function isAuthoredWaterRgb(rgb: number): boolean {
    return waterRgb.includes(rgb & 0xffffff);
}

/** The mask alpha byte for an authored water tile at edge-distance `level` (1 = touches land). */
export function authoredWaterAlpha(level: number): number {
    const l = Math.max(1, Math.min(AUTHORED_WATER_MAX_LEVEL, level | 0));
    return 1 + l * AUTHORED_WATER_ALPHA_STEP;
}

/** Inverse of authoredWaterAlpha; 0 for anything that is not an authored water value. */
export function authoredWaterLevel(alpha: number): number {
    return alpha >= 1 && alpha < 0x80 ? Math.floor((alpha - 1) / AUTHORED_WATER_ALPHA_STEP) : 0;
}

/**
 * Edge-distance levels for a width x height grid (row-major, index y * width + x) of water flags: 0 for land,
 * otherwise the 4-connected distance to the nearest land tile (outside the grid counts as land), capped at the max level.
 */
export function waterEdgeLevels(isWater: ArrayLike<number>, width: number, height: number): Uint8Array {
    const out = new Uint8Array(width * height);
    const queue = new Int32Array(width * height);
    let tail = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (!isWater[i]) continue;
            const edge =
                x === 0 || x === width - 1 || y === 0 || y === height - 1 ||
                !isWater[i - 1] || !isWater[i + 1] || !isWater[i - width] || !isWater[i + width];
            if (edge) {
                out[i] = 1;
                queue[tail++] = i;
            }
        }
    }
    for (let head = 0; head < tail; head++) {
        const i = queue[head];
        const level = out[i];
        if (level >= AUTHORED_WATER_MAX_LEVEL) continue;
        const x = i % width;
        const y = (i / width) | 0;
        const next = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1];
        for (const n of next) {
            if (n >= 0 && isWater[n] && out[n] === 0) {
                out[n] = level + 1;
                queue[tail++] = n;
            }
        }
    }
    // water the search never reached (cap) is as deep as it gets
    for (let i = 0; i < out.length; i++) if (isWater[i] && out[i] === 0) out[i] = AUTHORED_WATER_MAX_LEVEL;
    return out;
}

/**
 * Writes authored water into a water-mask RGBA array (4 bytes per tile, layers of width * height one after another),
 * for the tiles `isWater` (same layer layout) marks. Only the alpha byte of a tile whose alpha is 0 (not stock water)
 * is touched; rgb is left alone. Returns how many tiles were tagged.
 */
export function tagAuthoredWater(mask: Uint8Array, isWater: ArrayLike<number>, width: number, height: number, layers: number): number {
    const layerSize = width * height;
    let tagged = 0;
    for (let layer = 0; layer < layers; layer++) {
        const base = layer * layerSize;
        const flags = Array.prototype.slice.call(isWater, base, base + layerSize) as number[];
        if (!flags.some(Boolean)) continue;
        const levels = waterEdgeLevels(flags, width, height);
        for (let i = 0; i < layerSize; i++) {
            if (!flags[i]) continue;
            const a = (base + i) * 4 + 3;
            if (mask[a] !== 0) continue;
            mask[a] = authoredWaterAlpha(levels[i]);
            tagged++;
        }
    }
    return tagged;
}
