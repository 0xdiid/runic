/**
 * The per-texture fx material encoding (RENDERER-VFX-AUDIT.md section 4, E2): the spare channels of the RGBA8I
 * material table (render/render/textures/materials.ts, 6 rows per texture layer) that getMaterial() in
 * shaders/includes/material.glsl decodes under #ifdef VFX. No texture sets them, so those bytes stay zero. Layout:
 *
 *   row 1 .a   bits 0-2 effect (FX_EFFECT), bits 3-5 period class (FX_PERIODS index), bits 6-7 reserved
 *   row 5 .a   bits 0-3 emissive (0..15, /15), bits 4-7 p0 (0..15, /15)
 *   row 1 .g   bit 0 water flag (existing), bits 1-3 p1 (0..7, /7), bits 4-6 p2 (0..7, /7), bit 7 reserved
 *
 * Effect parameters (all 0..1; the audit's `water` effect is Phase 3):
 *   emissive  p0-p2 unused. The texture lights itself (own hue at full value) by `emissive`.
 *   pulse     p0 depth (0.3..1 of the emissive at the trough). Needs `emissive` > 0.
 *   scroll    p0 speed (1..4 texture repeats per period, snapped), p1 direction (angle, 0 = +v, clockwise).
 *   shimmer   p0 amplitude (about 6 % .. 26 % brightness swing).
 */
import { FX_EFFECT, fxPeriodIndex } from "./fxcodes";

export type FxMaterialEffect = "none" | "emissive" | "pulse" | "scroll" | "shimmer";
export type FxMaterial = {
    effect: FxMaterialEffect;
    /** 0..1: how much of the colour bypasses lighting and feeds bloom */
    emissive?: number;
    p0?: number;
    p1?: number;
    p2?: number;
    /** seconds; snapped to FX_PERIODS */
    period?: number;
};

const EFFECT_ID: Record<FxMaterialEffect, number> = {
    none: FX_EFFECT.none,
    emissive: FX_EFFECT.emissive,
    pulse: FX_EFFECT.pulse,
    scroll: FX_EFFECT.flow,
    shimmer: FX_EFFECT.shimmer,
};

const q = (v: number | undefined, max: number): number => Math.max(0, Math.min(max, Math.round((v ?? 0) * max)));

export type PackedFxMaterial = { row1a: number; row1gBits: number; row5a: number };

/** The three packed bytes of a material; all zero for `none` with nothing set. */
export function packFxMaterial(m: FxMaterial): PackedFxMaterial {
    const effect = EFFECT_ID[m.effect] ?? 0;
    const period = effect !== 0 ? fxPeriodIndex(m.period) : 0;
    return {
        row1a: effect | (period << 3),
        row1gBits: (q(m.p1, 7) << 1) | (q(m.p2, 7) << 4),
        row5a: q(m.emissive, 15) | (q(m.p0, 15) << 4),
    };
}
