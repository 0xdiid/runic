/**
 * Shared codes of the Phase 2 material / per-draw fx interface (docs/RENDERER-VFX-AUDIT.md E2, E3). Pure data:
 * loads in Node and in the render-data worker. The GLSL twin is render/shaders/includes/fx-material.glsl; a unit
 * test (tests/vfx-materials.test.ts) keeps the constants in step.
 */

/** Effect ids, shared by the material table (3 bits) and the per-draw word (3 bits). */
export const FX_EFFECT = { none: 0, sway: 1, shimmer: 2, flow: 3, pulse: 4, emissive: 5 } as const;
export type FxEffectName = keyof typeof FX_EFFECT;

/**
 * Cycle lengths (seconds) a period snaps to. Every entry divides the 3600 s clock wrap (u_fxTime.x), so a cycle
 * never jumps when the clock wraps. Index 4 (4 s) is the default.
 */
export const FX_PERIODS: readonly number[] = [1, 1.5, 2, 3, 4, 6, 8, 12];
export const FX_DEFAULT_PERIOD_INDEX = 4;

/** The index of the period class nearest `seconds` (in log space); the default class for 0 / NaN. */
export function fxPeriodIndex(seconds: number | undefined): number {
    if (!(typeof seconds === "number") || !(seconds > 0)) return FX_DEFAULT_PERIOD_INDEX;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < FX_PERIODS.length; i++) {
        const d = Math.abs(Math.log(seconds / FX_PERIODS[i]));
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    }
    return best;
}

/**
 * The glow palette (index 1..15; 0 = "no glow colour: the surface's own hue"). A fixed table, not allocated at
 * runtime, so the render-data worker and the main thread agree without talking. GLSL: FX_PALETTE.
 */
export const FX_PALETTE: readonly number[] = [
    0x000000, // 0: unused (no glow colour)
    0xffffff, 0x7fffd4, 0x2ee6c8, 0x66ccff, 0x6a8cff, 0xb08cff, 0xff7ad9, 0xff5a7a,
    0xff4a3a, 0xff8a2b, 0xffc94a, 0xfff08a, 0xb6ff5a, 0x5aff7a, 0xfff3d6,
];

/** The palette index (1..15) whose colour is nearest to `rgb` (0xRRGGBB). */
export function fxPaletteIndex(rgb: number): number {
    const r = (rgb >> 16) & 255;
    const g = (rgb >> 8) & 255;
    const b = rgb & 255;
    let best = 1;
    let bestD = Infinity;
    for (let i = 1; i < FX_PALETTE.length; i++) {
        const p = FX_PALETTE[i];
        const dr = r - ((p >> 16) & 255);
        const dg = g - ((p >> 8) & 255);
        const db = b - (p & 255);
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    }
    return best;
}
