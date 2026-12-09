/**
 * Interactive environment (Phase 5, RENDERER-VFX-AUDIT.md section 6): the per-frame "influencers" that ripple water, bend
 * foliage and kick up footstep puffs.
 *
 * Everything is derived from positions the client already renders (playerEcs / npcEcs); the simulation, the protocol and
 * the content are not touched. An influencer is an actor that is MOVING: its strength follows its recent motion and decays
 * to zero within about a second of it stopping, so a standing actor (every idle scene) contributes nothing and the
 * FxUniforms influencer slots stay all zero.
 *
 * Pure TS, Node-loadable (no GL, no DOM, no picogl). No per-frame allocation: all tables are fixed typed arrays.
 */
import type { FxConfig } from "./config";
import type { WorldEmitter } from "./particles/emitters";
import { TIME_WRAP } from "./particles/particleMath";
import { FX_INFLUENCER_COUNT } from "./uniforms";

/** Actors farther than this (tiles) from the focus are ignored. */
export const INFLUENCE_RANGE = 24;
/** Tracked actors at once (state slots); extra actors in range are ignored. */
export const TRACK_SLOTS = 64;
/** Influence radius written to the uniform (tiles): the ripple ring extent; bend uses a share of it. */
export const INFLUENCE_RADIUS = 1.8;
/** Seconds an actor keeps full strength after its last observed movement (positions update per client cycle, frames may not). */
export const MOTION_HOLD = 0.15;
/** Seconds the strength takes to fall from 1 to 0 after the hold. */
export const MOTION_DECAY = 0.8;
/** Seconds to ramp up from 0 to 1 when an actor starts moving. */
export const MOTION_ATTACK = 0.2;
/** Per-frame movement (tiles) that counts as moving; a jump beyond TELEPORT is a teleport, not motion. */
export const MOVE_EPSILON = 0.002;
export const TELEPORT = 4;

const FREE = -1;

type TierConfig = Pick<Readonly<FxConfig>, "quality" | "interactive" | "particles">;

/** Interactive environment: off on `low`; medium = water ripples + foliage bend; high adds footstep puffs. */
export function interactiveOn(c: TierConfig): boolean {
    return c.quality !== "off" && c.quality !== "low" && c.interactive.enabled && c.interactive.strength > 0;
}

/** Footstep puffs: `high` only, and they are particles, so `particles` must be on too. */
export function puffsOn(c: TierConfig): boolean {
    return c.quality === "high" && interactiveOn(c) && c.particles.enabled && c.particles.strength > 0;
}

/**
 * Tracks nearby actors across frames and packs the strongest/nearest into influencer slots.
 * Call begin(), observe() per candidate actor, then finish(); read `out` / `count`.
 */
export class InfluencerTracker {
    private readonly keys = new Int32Array(TRACK_SLOTS).fill(FREE);
    private readonly px = new Float64Array(TRACK_SLOTS);
    private readonly pz = new Float64Array(TRACK_SLOTS);
    private readonly tileX = new Int32Array(TRACK_SLOTS);
    private readonly tileZ = new Int32Array(TRACK_SLOTS);
    private readonly strength = new Float32Array(TRACK_SLOTS);
    private readonly lastMove = new Float64Array(TRACK_SLOTS);
    private readonly lastStep = new Float64Array(TRACK_SLOTS);
    private readonly seen = new Uint8Array(TRACK_SLOTS);
    private readonly pick = new Int32Array(FX_INFLUENCER_COUNT);
    private readonly pickD2 = new Float32Array(FX_INFLUENCER_COUNT);

    /** x, z, radius, strength per influencer, strongest-first not required but active ones come first. */
    readonly out = new Float32Array(FX_INFLUENCER_COUNT * 4);
    count = 0;

    private now = 0;
    private dt = 0;
    private fx = 0;
    private fz = 0;
    private scale = 1;
    private steps: FootstepHistory | undefined;
    private stepWrapped = 0;

    /**
     * Starts a frame. `now` and `dt` in seconds (dt is clamped); `focusX/Z` the controlled player's tile position (the
     * nearest-first selection and the range cut centre on it); `scale` the config strength (0..1); `steps` receives
     * footsteps when given (`wrappedNow` is the u_fxTime.x basis).
     */
    begin(now: number, dt: number, focusX: number, focusZ: number, scale: number, steps?: FootstepHistory, wrappedNow = now): void {
        this.now = now;
        this.dt = Math.min(Math.max(dt, 0), 0.1);
        this.fx = focusX;
        this.fz = focusZ;
        this.scale = scale;
        this.steps = steps;
        this.stepWrapped = wrappedNow;
        this.seen.fill(0);
    }

    /** One candidate actor this frame, at tile position (x, z). `key` identifies it across frames (>= 0). */
    observe(key: number, x: number, z: number, level = 0): void {
        const dx = x - this.fx;
        const dz = z - this.fz;
        if (dx * dx + dz * dz > INFLUENCE_RANGE * INFLUENCE_RANGE) return;
        let slot = -1;
        let free = -1;
        for (let i = 0; i < TRACK_SLOTS; i++) {
            const k = this.keys[i];
            if (k === key) {
                slot = i;
                break;
            }
            if (k === FREE && free < 0) free = i;
        }
        const now = this.now;
        if (slot < 0) {
            if (free < 0) return; // table full: this actor is not tracked
            slot = free;
            this.keys[slot] = key;
            this.px[slot] = x;
            this.pz[slot] = z;
            this.tileX[slot] = Math.floor(x);
            this.tileZ[slot] = Math.floor(z);
            this.strength[slot] = 0;
            this.lastMove[slot] = -1e9;
            this.lastStep[slot] = -1e9;
            this.seen[slot] = 1;
            return;
        }
        this.seen[slot] = 1;
        const mx = x - this.px[slot];
        const mz = z - this.pz[slot];
        const d2 = mx * mx + mz * mz;
        this.px[slot] = x;
        this.pz[slot] = z;
        let moved = false;
        if (d2 > TELEPORT * TELEPORT) {
            // a teleport or a respawn: forget the old motion
            this.strength[slot] = 0;
            this.lastMove[slot] = -1e9;
            this.tileX[slot] = Math.floor(x);
            this.tileZ[slot] = Math.floor(z);
        } else if (d2 > MOVE_EPSILON * MOVE_EPSILON) {
            moved = true;
            this.lastMove[slot] = now;
        }
        const idle = now - this.lastMove[slot];
        let s = this.strength[slot];
        if (idle <= MOTION_HOLD) s = Math.min(1, s + this.dt / MOTION_ATTACK);
        else s = Math.max(0, s - this.dt / MOTION_DECAY);
        this.strength[slot] = s;
        // a footstep: the actor entered a new tile while moving (rate-limited per actor)
        const tx = Math.floor(x);
        const tz = Math.floor(z);
        if (tx !== this.tileX[slot] || tz !== this.tileZ[slot]) {
            this.tileX[slot] = tx;
            this.tileZ[slot] = tz;
            if (moved && this.steps && now - this.lastStep[slot] >= 0.14) {
                this.lastStep[slot] = now;
                this.steps.add(x, z, level, this.stepWrapped);
            }
        }
    }

    /**
     * Ends the frame: frees the slots of actors not seen, then packs up to 16 actors that currently have strength, nearest to
     * the focus first. Returns the count; `out` holds [x, z, radius, strength] per entry, the rest zero.
     */
    finish(): number {
        let n = 0;
        const pick = this.pick;
        const pd = this.pickD2;
        for (let i = 0; i < TRACK_SLOTS; i++) {
            if (this.keys[i] === FREE) continue;
            if (!this.seen[i]) {
                this.keys[i] = FREE;
                continue;
            }
            if (this.strength[i] <= 0.001) continue;
            const dx = this.px[i] - this.fx;
            const dz = this.pz[i] - this.fz;
            const d2 = dx * dx + dz * dz;
            // insertion into the sorted (nearest-first) list of at most FX_INFLUENCER_COUNT
            let at = n;
            while (at > 0 && pd[at - 1] > d2) at--;
            if (at >= FX_INFLUENCER_COUNT) continue;
            const last = Math.min(n, FX_INFLUENCER_COUNT - 1);
            for (let j = last; j > at; j--) {
                pick[j] = pick[j - 1];
                pd[j] = pd[j - 1];
            }
            pick[at] = i;
            pd[at] = d2;
            if (n < FX_INFLUENCER_COUNT) n++;
        }
        const out = this.out;
        for (let j = 0; j < n; j++) {
            const i = pick[j];
            out[j * 4] = this.px[i];
            out[j * 4 + 1] = this.pz[i];
            out[j * 4 + 2] = INFLUENCE_RADIUS;
            out[j * 4 + 3] = this.strength[i] * this.scale;
        }
        out.fill(0, n * 4);
        this.count = n;
        return n;
    }

    /** Forgets everything (interactive switched off). */
    clear(): void {
        this.keys.fill(FREE);
        this.strength.fill(0);
        this.out.fill(0);
        this.count = 0;
    }

    /** Tracked actor count (tests). */
    tracked(): number {
        let n = 0;
        for (let i = 0; i < TRACK_SLOTS; i++) if (this.keys[i] !== FREE) n++;
        return n;
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Footsteps

/** Ring buffer size: the last N footsteps. */
export const FOOTSTEP_CAPACITY = 24;
/** Seconds a puff stays in the buffer: longer than the dust preset's longest particle life. */
export const FOOTSTEP_LIFE = 1.0;

/**
 * A tiny ring buffer of recent footsteps, kept as preallocated emitter records so the particle planner reads them
 * without copying. Particles are closed-form from (seed, slot, time since `born`), so the history is the only state.
 * `preset` is -1 for an empty or expired entry.
 */
export class FootstepHistory {
    readonly entries: WorldEmitter[] = [];
    private head = 0;
    private seed = 0x9e3779b1;
    /** Entries live (set by update). */
    live = 0;
    /** Ground height (render y, tiles) at a world position; replaced by the renderer. */
    ground: (x: number, z: number, level: number) => number = () => 0;

    constructor(
        readonly preset: number,
        readonly capacity = FOOTSTEP_CAPACITY,
    ) {
        for (let i = 0; i < capacity; i++) {
            this.entries.push({ preset: -1, x: 0, y: 0, z: 0, sizeX: 1, sizeY: 1, rot: 0, seed: 0, id: i, born: 0 });
        }
    }

    add(x: number, z: number, level: number, wrappedNow: number): void {
        if (this.preset < 0) return;
        const e = this.entries[this.head];
        this.head = (this.head + 1) % this.capacity;
        e.preset = this.preset;
        e.x = x;
        e.z = z;
        e.y = this.ground(x, z, level);
        // xorshift32: a fresh seed per footstep so the puffs differ
        let s = this.seed;
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        this.seed = s >>> 0;
        e.seed = this.seed >>> 8;
        e.born = wrappedNow;
    }

    /** Expires old entries (call once per frame) and returns how many are live. */
    update(wrappedNow: number): number {
        let n = 0;
        for (let i = 0; i < this.capacity; i++) {
            const e = this.entries[i];
            if (e.preset < 0) continue;
            const age = (((wrappedNow - (e.born ?? 0)) % TIME_WRAP) + TIME_WRAP) % TIME_WRAP;
            if (age > FOOTSTEP_LIFE) e.preset = -1;
            else n++;
        }
        this.live = n;
        return n;
    }

    clear(): void {
        for (const e of this.entries) e.preset = -1;
        this.live = 0;
    }
}
