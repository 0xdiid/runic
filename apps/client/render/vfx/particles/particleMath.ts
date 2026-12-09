/**
 * The closed-form particle: everything about one particle is a pure function of (emitter seed, slot index, time), so
 * there is no simulation state, no transform feedback and nothing to keep in step with a paused or scrubbed clock.
 * particleShaders.ts is the GLSL twin of `particleAt` (same integer hash, same formulas); a unit test pins the hash and
 * the bounds, and the harness (which pins the clock) pins the pixels.
 *
 * Never uses Math.random: the harness forces it to 0.5.
 */
import type { ParticlePreset } from "./presets";

const K = 0x9e3779b9;

/** 32-bit integer hash (lowbias32 variant). GLSL: `hash(uint)`. */
export function hash32(x: number): number {
    x = x >>> 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d) >>> 0;
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b) >>> 0;
    x ^= x >>> 16;
    return x >>> 0;
}

/** The k-th uniform [0, 1) random of a hash state (24 bits, exact in float32). GLSL: `rnd(uint, uint)`. */
export function rnd(h: number, k: number): number {
    return (hash32((h + Math.imul(k, K)) >>> 0) >>> 8) / 16777216;
}

/** The per-slot hash. GLSL: `slotHash`. */
export function slotHash(seed: number, index: number): number {
    return hash32((seed ^ Math.imul(index + 1, 0x85ebca6b)) >>> 0);
}

/** The per-cycle (respawn) hash. GLSL: `cycleHash`. */
export function cycleHash(slot: number, cycle: number): number {
    return hash32((slot ^ Math.imul((cycle >>> 0) + 1, 0xc2b2ae35)) >>> 0);
}

export type EmitterShape = {
    sizeX: number;
    sizeY: number;
    /** Quarter turns of the loc (0..3). */
    rot: number;
};

export type Wind = { x: number; y: number; strength: number };

export type ParticleSample = {
    /** Offset from the emitter position in tiles; y is up. Rotation applied. */
    x: number;
    y: number;
    z: number;
    /** 0..1 through the particle's life. */
    age01: number;
    /** Seconds since birth. */
    age: number;
    /** Quad size in tiles. */
    size: number;
    alpha: number;
    r: number;
    g: number;
    b: number;
    /** Respawn count: changes when the particle is reborn. */
    cycle: number;
    /** False for a one-shot slot before its start or after its life (not drawn); always true for a looping slot. */
    alive: boolean;
};

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Rotates an (x, z) offset by `rot` quarter turns (the same turn the loc has). */
export function rotateXZ(x: number, z: number, rot: number): [number, number] {
    switch (rot & 3) {
        case 1:
            return [-z, x];
        case 2:
            return [-x, -z];
        case 3:
            return [z, -x];
        default:
            return [x, z];
    }
}

/** The lifetime of one slot in seconds. */
export function slotLife(p: ParticlePreset, seed: number, index: number): number {
    const hs = slotHash(seed, index);
    return p.lifetime * (1 + p.lifeJitter * (rnd(hs, 1) * 2 - 1));
}

/** Seconds the page time wraps at (u_fxTime.x). */
export const TIME_WRAP = 3600;
/** A one-shot slot starts up to this many seconds after the burst's start (a per-slot stagger). */
export const ONE_SHOT_STAGGER = 0.12;

/**
 * One particle at page time `t` (seconds). Deterministic: the same arguments always give the same sample. With `born`
 * (a footstep puff, vfx/interactive.ts) the slot lives once, from `born` plus its stagger, instead of looping: the twin of
 * the `a_extra.z` branch in particleShaders.ts.
 */
export function particleAt(p: ParticlePreset, seed: number, index: number, t: number, e: EmitterShape, wind: Wind, born?: number): ParticleSample {
    const hs = slotHash(seed, index);
    const phase = rnd(hs, 0);
    const life = p.lifetime * (1 + p.lifeJitter * (rnd(hs, 1) * 2 - 1));
    const u = t / life + phase;
    let cycle = Math.floor(u);
    let age01 = u - cycle;
    let age = age01 * life;
    let alive = true;
    if (born !== undefined) {
        let sa = t - born;
        if (sa < 0) sa += TIME_WRAP;
        age = sa - phase * ONE_SHOT_STAGGER;
        age01 = age / life;
        cycle = 0;
        alive = age >= 0 && age01 < 1;
    }
    const hc = cycleHash(hs, cycle);
    const r0 = rnd(hc, 0);
    const r1 = rnd(hc, 1);
    const r2 = rnd(hc, 2);
    const r3 = rnd(hc, 3);
    const r4 = rnd(hc, 4);
    const r5 = rnd(hc, 5);
    const r6 = rnd(hc, 6);
    const r7 = rnd(hc, 7);

    // spawn point (before rotation)
    const sx = p.spawn.scaleWithLoc ? Math.max(1, e.sizeX) * 0.5 : 1;
    const sz = p.spawn.scaleWithLoc ? Math.max(1, e.sizeY) * 0.5 : 1;
    let px = 0;
    let pz = 0;
    if (p.spawn.shape === "box") {
        px = (r0 * 2 - 1) * p.spawn.radius * sx;
        pz = (r1 * 2 - 1) * p.spawn.radius * sz;
    } else if (p.spawn.shape === "disc") {
        const rr = Math.sqrt(r0) * p.spawn.radius;
        px = Math.cos(r1 * TAU) * rr * sx;
        pz = Math.sin(r1 * TAU) * rr * sz;
    }
    const py = (r2 - 0.5) * p.spawn.height;

    const vx = p.velocity[0] + p.jitter[0] * (r3 * 2 - 1);
    const vy = p.velocity[1] + p.jitter[1] * (r4 * 2 - 1);
    const vz = p.velocity[2] + p.jitter[2] * (r5 * 2 - 1);

    // everything horizontal, then turned with the loc
    const wob = p.wobble.amp;
    const wph = p.wobble.freq * age;
    let hx = p.origin[0] + px + vx * age + wob * Math.sin(TAU * (wph + r6));
    let hz = p.origin[2] + pz + vz * age + wob * Math.cos(TAU * (wph * 0.83 + r7));
    [hx, hz] = rotateXZ(hx, hz, e.rot);
    hx += wind.x * wind.strength * p.wind * age;
    hz += wind.y * wind.strength * p.wind * age;
    const y = p.origin[1] + py + vy * age - 0.5 * p.gravity * age * age + wob * 0.5 * Math.sin(TAU * (wph * 1.17 + r5));

    const size = (p.size[0] + (p.size[1] - p.size[0]) * age01) * (1 + p.sizeJitter * (r6 * 2 - 1));
    let alpha = p.alpha.peak;
    if (p.alpha.fadeIn > 0) alpha *= clamp01(age01 / p.alpha.fadeIn);
    if (p.alpha.fadeOut > 0) alpha *= clamp01((1 - age01) / p.alpha.fadeOut);
    if (p.blink && p.blink.depth > 0) {
        const b = 0.5 + 0.5 * Math.sin(TAU * (p.blink.rate * t + rnd(hs, 2)));
        alpha *= 1 - p.blink.depth + p.blink.depth * b * b;
    }
    const c0 = p.color[0];
    const c1 = p.color[1];
    const lerp = (a: number, b: number) => (a + (b - a) * age01) / 255;
    const k = 1 + p.emissive * 0.6;
    return {
        x: hx,
        y,
        z: hz,
        age01,
        age,
        size,
        alpha,
        r: lerp((c0 >> 16) & 255, (c1 >> 16) & 255) * k,
        g: lerp((c0 >> 8) & 255, (c1 >> 8) & 255) * k,
        b: lerp(c0 & 255, c1 & 255) * k,
        cycle,
        alive,
    };
}

/**
 * Loose bounds of a particle's offset from the emitter, per axis, in tiles (y up) for the preset: every sample of
 * `particleAt` over any time stays inside it. Used by the culling radius and checked by a unit test.
 */
export function offsetBounds(p: ParticlePreset, e: EmitterShape, wind: Wind): { x: number; yMin: number; yMax: number; z: number } {
    const sx = p.spawn.scaleWithLoc ? Math.max(1, e.sizeX) * 0.5 : 1;
    const sz = p.spawn.scaleWithLoc ? Math.max(1, e.sizeY) * 0.5 : 1;
    const L = p.lifetime * (1 + p.lifeJitter);
    const spawnX = p.spawn.shape === "point" ? 0 : p.spawn.radius * Math.max(sx, sz);
    const horiz = Math.max(Math.abs(p.origin[0]), Math.abs(p.origin[2])) + spawnX + (Math.max(Math.abs(p.velocity[0]) + p.jitter[0], Math.abs(p.velocity[2]) + p.jitter[2])) * L + p.wobble.amp + Math.abs(p.wind) * wind.strength * L;
    const up = p.origin[1];
    const vyMax = p.velocity[1] + p.jitter[1];
    const vyMin = p.velocity[1] - p.jitter[1];
    const g = p.gravity;
    // y(a) = up + vy a - g a^2 / 2 over a in [0, L], plus the wobble
    const yAt = (vy: number, a: number) => up + vy * a - 0.5 * g * a * a;
    const ys = [yAt(vyMax, 0), yAt(vyMax, L), yAt(vyMin, L), yAt(vyMin, 0)];
    if (g !== 0) for (const vy of [vyMax, vyMin]) {
        const a = vy / g;
        if (a > 0 && a < L) ys.push(yAt(vy, a));
    }
    return { x: horiz, z: horiz, yMin: Math.min(...ys) - p.spawn.height - p.wobble.amp, yMax: Math.max(...ys) + p.spawn.height + p.wobble.amp };
}
