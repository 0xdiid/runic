/** Pure bloom helpers (mirrored by bloomShaders.ts where noted); unit-tested without GL. */
import type { FxQuality } from "../config";

/** Soft-knee width in brightness units. */
export const BLOOM_KNEE = 0.2;

/** Downsample mips per quality tier (the chain length before clamping to the frame size). */
export function bloomMipCount(quality: FxQuality, width: number, height: number): number {
    const tier = quality === "high" ? 5 : quality === "medium" ? 4 : quality === "low" ? 3 : 0;
    if (tier === 0) return 0;
    // keep the smallest mip at least 4 px on its short side
    const fit = Math.floor(Math.log2(Math.max(1, Math.min(width, height) * baseScale(quality)))) - 1;
    return Math.max(1, Math.min(tier, fit));
}

/** Resolution of the first (extract) mip relative to the frame: low works at a quarter, the rest at a half. */
export function baseScale(quality: FxQuality): number {
    return quality === "low" ? 0.25 : 0.5;
}

/** Sizes of every mip, largest first. */
export function bloomMipSizes(quality: FxQuality, width: number, height: number): { w: number; h: number }[] {
    const n = bloomMipCount(quality, width, height);
    const out: { w: number; h: number }[] = [];
    let w = Math.max(1, Math.ceil(width * baseScale(quality)));
    let h = Math.max(1, Math.ceil(height * baseScale(quality)));
    for (let i = 0; i < n; i++) {
        out.push({ w, h });
        w = Math.max(1, Math.ceil(w / 2));
        h = Math.max(1, Math.ceil(h / 2));
    }
    return out;
}

/** Bright-pass contribution factor (0..1) for a pixel of brightness `b`: the soft-knee curve of the extract shader. */
export function kneeCurve(b: number, threshold: number, knee = BLOOM_KNEE): number {
    const soft0 = Math.min(Math.max(b - threshold + knee, 0), 2 * knee);
    const soft = (soft0 * soft0) / (4 * knee + 1e-4);
    return Math.max(soft, b - threshold) / Math.max(b, 1e-4);
}

/** Weight each upsample step carries from the smaller mip: `radius` 0..1 widens the glow. */
export function upsampleWeight(radius: number): number {
    const r = Math.min(1, Math.max(0, radius));
    return 0.4 + 0.55 * r;
}

/** 1 / sum of the weights the mips end up with, so `intensity` is independent of radius and mip count. */
export function bloomNorm(weight: number, mips: number): number {
    let sum = 0;
    let w = 1;
    for (let i = 0; i < mips; i++) {
        sum += w;
        w *= weight;
    }
    return 1 / sum;
}
