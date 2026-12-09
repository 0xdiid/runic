/**
 * Per-draw fx word (RENDERER-VFX-AUDIT.md E3): the 16-bit `.a` of the model-info texture (RGBA16UI), one per draw
 * instance. It is built at scene-build time from a loc's `fx` params (loc opcode 249, keys 0xF00000..0xF00005,
 * packages/world-authoring/src/fx.ts) in the render-data worker, so this module imports nothing from the DOM, config
 * or picogl.
 *
 * Bit layout (0 = no fx, which is what every loc without fx params gets):
 *
 *   bits  0-3   glow colour: FX_PALETTE index, 0 = none (the surface's own hue)
 *   bits  4-7   emissive amount, 0..15 (/15)
 *   bits  8-10  effect: FX_EFFECT (0 none, 1 sway, 2 shimmer, 3 flow, 4 pulse)
 *   bits 11-13  period class: FX_PERIODS index (only stored when an effect is set)
 *   bit  14     lit "glow": the emissive lift applies only to faces whose own colour is near the glow colour (0 = all faces)
 *   bit  15     reserved, 0
 *
 * The phase offset (so neighbouring glow caps do not breathe in step) is not stored: the vertex shader hashes it
 * from the instance's tile position.
 *
 * A draw without fx writes 0. The loc id is in `.b` bit 3 and the interact draw commands.
 */
import { FX_PARAM, OBJECT_FX_EFFECTS } from "../../../../packages/world-authoring/src/fx";
import { FX_EFFECT, fxPaletteIndex, fxPeriodIndex } from "./fxcodes";

export const FX_LIT_GLOW_BIT = 1 << 14;

/** Decoded per-loc fx (the values `ObjectFx` authors, in cache units). */
export type LocFx = {
    /** 0..1 */
    emissive?: number;
    /** 0xRRGGBB */
    glow?: number;
    /** FX_EFFECT id: 0 none .. 4 pulse */
    effect?: number;
    /** seconds */
    period?: number;
    /** Particle preset name(s), comma separated. */
    particles?: string;
    /** 0 all (default), 1 glow-coloured faces only */
    lit?: number;
};

type ParamsLike = { get(key: number): number | string | undefined };

/** Packs fx into the 16-bit word. Returns 0 when nothing would change the look. */
export function packLocFx(fx: LocFx): number {
    const emissive = Math.max(0, Math.min(15, Math.round((fx.emissive ?? 0) * 15)));
    const glow = fx.glow !== undefined && emissive > 0 ? fxPaletteIndex(fx.glow) : 0;
    let effect = fx.effect ?? 0;
    if (!(effect >= 0 && effect <= FX_EFFECT.pulse) || effect !== Math.floor(effect)) effect = 0;
    const period = effect !== 0 ? fxPeriodIndex(fx.period) : 0;
    const lit = fx.lit === 1 && glow > 0 ? FX_LIT_GLOW_BIT : 0;
    return glow | (emissive << 4) | (effect << 8) | (period << 11) | lit;
}

/** Whether the word asks for the vertex sway effect. */
export function fxWordSways(word: number | undefined): boolean {
    return word !== undefined && ((word >> 8) & 7) === FX_EFFECT.sway;
}

export type UnpackedLocFx = { glow: number; emissive: number; effect: number; period: number; lit: number };

export function unpackLocFx(word: number): UnpackedLocFx {
    return { glow: word & 15, emissive: (word >> 4) & 15, effect: (word >> 8) & 7, period: (word >> 11) & 7, lit: (word >> 14) & 1 };
}

/** Reads a loc's fx params. Undefined when it has none. */
export function locFxFromParams(params: ParamsLike | undefined): LocFx | undefined {
    if (!params) return undefined;
    const num = (key: number): number | undefined => {
        const v = params.get(key);
        return typeof v === "number" ? v : undefined;
    };
    const e = num(FX_PARAM.emissive);
    const g = num(FX_PARAM.glow);
    const xi = num(FX_PARAM.effect);
    const x = xi === undefined ? undefined : FX_EFFECT[OBJECT_FX_EFFECTS[xi]];
    const p = num(FX_PARAM.period);
    const l = num(FX_PARAM.lit);
    const pr = params.get(FX_PARAM.particles);
    const particles = typeof pr === "string" && pr !== "" ? pr : undefined;
    if (e === undefined && g === undefined && xi === undefined && p === undefined && l === undefined && particles === undefined) return undefined;
    const out: LocFx = { emissive: e === undefined ? undefined : e / 1000, glow: g, effect: x, period: p === undefined ? undefined : p / 1000 };
    if (particles !== undefined) out.particles = particles;
    if (l !== undefined) out.lit = l;
    return out;
}

/** The particle preset name(s) of a loc: its string param; undefined when it has none. */
export function locParticleNames(params: ParamsLike | undefined): string | undefined {
    const v = params?.get(FX_PARAM.particles);
    return typeof v === "string" && v !== "" ? v : undefined;
}

/** The fx word for a loc from its params, else 0. The cheap path for ordinary locs. */
export function locFxWord(params: ParamsLike | undefined): number {
    if (params === undefined) return 0;
    const fx = locFxFromParams(params);
    return fx ? packLocFx(fx) : 0;
}
