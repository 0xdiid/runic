/**
 * Particle emitters: where they come from, how they are stored, and which of them draw each frame.
 *
 * Flow: the render-data worker (loc/SceneLocs.ts) turns each loc that carries a `particles` param (or a dev override)
 * into plain `EmitterRecord`s, in map-square-local tiles. The main thread registers them per map square when the
 * square is created or its locs reload (WebGLMapSquare), and drops them when the square is deleted. Each frame
 * `ParticlePlanner.plan` culls them by distance and frustum, spends the quality tier's budget nearest first, and
 * sorts each preset's batch back to front.
 *
 * Particles never read or write gameplay state: emitters are derived only from static loc data.
 * Pure TS, Node-loadable.
 */
import { hash32 } from "./particleMath";
import { PARTICLE_NAME_RE, PARTICLE_PRESETS, PARTICLE_PRESET_NAMES, emitterRadius, presetIndex, slotCount } from "./presets";

/** What the worker sends, per emitter, in map-square-local tiles (render axes: y is down, so up is negative). */
export type EmitterRecord = {
    /** Index into PARTICLE_PRESET_NAMES. */
    preset: number;
    x: number;
    y: number;
    z: number;
    /** Footprint in tiles, already swapped for the loc's rotation. */
    sizeX: number;
    sizeY: number;
    /** Quarter turns. */
    rot: number;
    /** 0..2^24 */
    seed: number;
};

/** Resolves a (possibly comma separated) preset string to preset indices; unknown or malformed names are dropped. */
export function resolvePresetNames(names: string | undefined): number[] {
    if (!names) return [];
    const out: number[] = [];
    for (const raw of names.split(",")) {
        const n = raw.trim();
        if (!PARTICLE_NAME_RE.test(n)) continue;
        const i = presetIndex(n);
        if (i >= 0 && !out.includes(i)) out.push(i);
    }
    return out;
}

/** A stable seed for one emitter: the same loc at the same place always gets the same one. */
export function emitterSeed(locId: number, tileX: number, tileY: number, level: number, preset: number): number {
    let h = hash32((locId | 0) + 0x1234567);
    h = hash32((h ^ Math.imul((tileX | 0) + 1, 0x85ebca6b)) >>> 0);
    h = hash32((h ^ Math.imul((tileY | 0) + 1, 0xc2b2ae35)) >>> 0);
    h = hash32((h ^ Math.imul(((level | 0) << 8) + preset + 1, 0x27d4eb2f)) >>> 0);
    return h >>> 8;
}

// ---------------------------------------------------------------------------------------------------------------
// Registry (main thread): world-space emitters per map square

/** An emitter in world tiles. */
export type WorldEmitter = EmitterRecord & {
    id: number;
    /**
     * Set on one-shot emitters (footstep puffs, vfx/interactive.ts): the u_fxTime.x second the burst began. Its slots then
     * live once from that moment instead of looping. `preset < 0` marks an expired one-shot, which is skipped.
     */
    born?: number;
};

const squares = new Map<number, WorldEmitter[]>();
let version = 0;

/**
 * Replaces a map square's emitters. `baseX/baseZ` is the square's origin in world tiles (renderPos * 64). An empty
 * list frees the entry.
 */
export function setSquareEmitters(squareId: number, records: readonly EmitterRecord[] | undefined, baseX: number, baseZ: number): void {
    if (!records || records.length === 0) {
        clearSquareEmitters(squareId);
        return;
    }
    squares.set(
        squareId,
        records.map((r, i) => ({ ...r, x: r.x + baseX, z: r.z + baseZ, id: i })),
    );
    version++;
}

/** Frees a map square's emitters (the square unloaded). */
export function clearSquareEmitters(squareId: number): void {
    if (squares.delete(squareId)) version++;
}

export function emitterVersion(): number {
    return version;
}

export function emitterTotal(): number {
    let n = 0;
    for (const l of squares.values()) n += l.length;
    return n;
}

export function forEachEmitter(fn: (e: WorldEmitter) => void): void {
    for (const l of squares.values()) for (const e of l) fn(e);
}

export function clearAllEmitters(): void {
    squares.clear();
    version++;
}

// ---------------------------------------------------------------------------------------------------------------
// Per-frame plan

/** Total particle slots per quality tier (audit section 7). */
export const PARTICLE_BUDGET = { off: 0, low: 300, medium: 1500, high: 4000 } as const;
/** Floats per emitter in a batch buffer: pos+seed, size+count, rot+fade. */
export const EMITTER_FLOATS = 12;
export const MAX_EMITTERS_PER_PRESET = 128;

export type FrameView = {
    /** Column-major view-projection matrix (clip = M * world), world in tiles. */
    viewProj: ArrayLike<number>;
    /** Camera eye in world tiles. */
    eye: readonly [number, number, number];
    /** Player position (x, z) for the fog-range cut. */
    fogEnd?: number;
};

export type PlanOptions = {
    tier: keyof typeof PARTICLE_BUDGET;
    /** FxConfig.particles.strength, 0..1: scales how many slots each emitter runs. */
    strength: number;
    /** Overrides the tier budget (tests). */
    budget?: number;
    /** Multiplies the slots of one-shot emitters (`born` set); 1 when omitted. */
    oneShotScale?: number;
};

export type Batch = {
    preset: number;
    /** Emitters in `data`. */
    emitters: number;
    /** Most slots any emitter in the batch runs: the vertex count per instance is 6 x this. */
    maxSlots: number;
    data: Float32Array;
};

/** Six frustum planes (a, b, c, d; inside is dot >= 0) from a column-major view-projection matrix (Gribb-Hartmann). */
export function frustumPlanes(m: ArrayLike<number>, out: Float32Array = new Float32Array(24)): Float32Array {
    const row = (r: number, c: number) => m[c * 4 + r];
    let o = 0;
    for (const [sign, r] of [[1, 0], [-1, 0], [1, 1], [-1, 1], [1, 2], [-1, 2]] as const) {
        let a = row(3, 0) + sign * row(r, 0);
        let b = row(3, 1) + sign * row(r, 1);
        let c = row(3, 2) + sign * row(r, 2);
        let d = row(3, 3) + sign * row(r, 3);
        const len = Math.hypot(a, b, c) || 1;
        a /= len;
        b /= len;
        c /= len;
        d /= len;
        out[o++] = a;
        out[o++] = b;
        out[o++] = c;
        out[o++] = d;
    }
    return out;
}

/** Whether a sphere touches the frustum. */
export function sphereInFrustum(planes: Float32Array, x: number, y: number, z: number, r: number): boolean {
    for (let i = 0; i < 24; i += 4) {
        if (planes[i] * x + planes[i + 1] * y + planes[i + 2] * z + planes[i + 3] < -r) return false;
    }
    return true;
}

type Candidate = { e: WorldEmitter; d2: number; slots: number; fade: number };

export class ParticlePlanner {
    /** Culls one emitter (distance, frustum, slot count, range fade) and, if it survives, adds it to the candidates. */
    private consider(e: WorldEmitter, view: FrameView, opts: PlanOptions, ex: number, ey: number, ez: number): void {
        const p = PARTICLE_PRESETS[PARTICLE_PRESET_NAMES[e.preset]];
        if (!p) return;
        const dx = e.x - ex;
        const dz = e.z - ez;
        const dy = e.y - ey;
        const d2 = dx * dx + dy * dy + dz * dz;
        const range = Math.min(p.range, view.fogEnd ?? Infinity);
        const r = emitterRadius(p, e.sizeX, e.sizeY);
        if (d2 > (range + r) * (range + r)) return;
        if (!sphereInFrustum(this.planes, e.x, e.y, e.z, r)) return;
        const slots = slotCount(p, e.sizeX, e.sizeY, e.born !== undefined ? opts.strength * (opts.oneShotScale ?? 1) : opts.strength);
        if (slots <= 0) return;
        const d = Math.sqrt(d2);
        const fade = Math.min(1, Math.max(0, (range - d) / Math.max(1, range * 0.25)));
        if (fade <= 0) return;
        this.cands.push({ e, d2, slots, fade });
    }

    private readonly planes = new Float32Array(24);
    private readonly cands: Candidate[] = [];
    private readonly batches: Batch[] = PARTICLE_PRESET_NAMES.map((_, preset) => ({
        preset,
        emitters: 0,
        maxSlots: 0,
        data: new Float32Array(MAX_EMITTERS_PER_PRESET * EMITTER_FLOATS),
    }));
    private readonly out: Batch[] = [];
    /** Slots drawn / emitters drawn / emitters considered, last frame (profiler gauges and tests). */
    stats = { slots: 0, emitters: 0, considered: 0 };

    /**
     * Plans the frame. `extra` is a second list of emitters (the live footstep puffs) considered together with the
     * registry's, so the tier budget and the back-to-front order cover both.
     */
    plan(view: FrameView, opts: PlanOptions, extra?: readonly WorldEmitter[]): readonly Batch[] {
        const out = this.out;
        out.length = 0;
        this.stats = { slots: 0, emitters: 0, considered: 0 };
        const budget = opts.budget ?? PARTICLE_BUDGET[opts.tier];
        if (budget <= 0 || opts.strength <= 0 || (squares.size === 0 && !extra?.length)) return out;
        frustumPlanes(view.viewProj, this.planes);
        const [ex, ey, ez] = view.eye;
        const cands = this.cands;
        cands.length = 0;
        let considered = 0;
        for (const list of squares.values()) {
            for (const e of list) {
                considered++;
                this.consider(e, view, opts, ex, ey, ez);
            }
        }
        if (extra) {
            for (const e of extra) {
                if (e.preset < 0) continue;
                considered++;
                this.consider(e, view, opts, ex, ey, ez);
            }
        }
        this.stats.considered = considered;
        if (cands.length === 0) return out;

        // nearest first spends the budget; the far ones thin out or drop
        cands.sort((a, b) => a.d2 - b.d2);
        let left = budget;
        const chosen: Candidate[] = [];
        for (const c of cands) {
            if (left <= 0) break;
            const n = Math.min(c.slots, left);
            if (n < Math.min(4, c.slots)) break;
            c.slots = n;
            left -= n;
            chosen.push(c);
        }
        // back to front within a batch (alpha blending); `chosen` is near to far, so walk it in reverse
        for (const b of this.batches) {
            b.emitters = 0;
            b.maxSlots = 0;
        }
        for (let i = chosen.length - 1; i >= 0; i--) {
            const c = chosen[i];
            const b = this.batches[c.e.preset];
            if (b.emitters >= MAX_EMITTERS_PER_PRESET) continue;
            const o = b.emitters++ * EMITTER_FLOATS;
            const d = b.data;
            d[o] = c.e.x;
            d[o + 1] = c.e.y;
            d[o + 2] = c.e.z;
            d[o + 3] = c.e.seed;
            d[o + 4] = c.e.sizeX;
            d[o + 5] = c.e.sizeY;
            d[o + 6] = c.slots;
            d[o + 7] = 0;
            d[o + 8] = c.e.rot;
            d[o + 9] = c.fade;
            d[o + 10] = c.e.born !== undefined ? c.e.born + 1 : 0;
            d[o + 11] = 0;
            if (c.slots > b.maxSlots) b.maxSlots = c.slots;
            this.stats.slots += c.slots;
            this.stats.emitters++;
        }
        // alpha-blended batches first (they need the most care and sit under the additive glints)
        for (const blend of ["alpha", "add"] as const) {
            for (const b of this.batches) {
                if (b.emitters > 0 && PARTICLE_PRESETS[PARTICLE_PRESET_NAMES[b.preset]].blend === blend) out.push(b);
            }
        }
        return out;
    }
}

/** Eye position (world tiles) of a rigid view matrix (rotation + translation only), column-major. */
export function eyeFromView(m: ArrayLike<number>, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
    const tx = m[12];
    const ty = m[13];
    const tz = m[14];
    out[0] = -(m[0] * tx + m[1] * ty + m[2] * tz);
    out[1] = -(m[4] * tx + m[5] * ty + m[6] * tz);
    out[2] = -(m[8] * tx + m[9] * ty + m[10] * tz);
    return out;
}
