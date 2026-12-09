/**
 * Particle presets (docs/VFX-AUTHORING.md): a JSON-shaped table, validated at load. A preset is the whole
 * behaviour of one kind of emitter; the simulation (particleMath.ts, particleShaders.ts) is a pure function of it.
 *
 * Units: tiles (1 tile = 128 model units) and seconds. `y` is up everywhere in this file (the renderer's y points down).
 * Pure data, Node-loadable: no GL, no DOM.
 */

export type ParticleBlend = "add" | "alpha";
/** square: a hard quad; disc: a hard round dot; soft: a smooth radial falloff; cross: a four-point glint. */
export type ParticleShape = "square" | "disc" | "soft" | "cross";
export type SpawnShape = "point" | "box" | "disc";

export type ParticlePreset = {
    blend: ParticleBlend;
    shape: ParticleShape;
    /** Particles per second per emitter at area scale 1; with `lifetime` it sets the slot count. */
    rate: number;
    /** Seconds a particle lives (mean). */
    lifetime: number;
    /** 0..1: each slot's lifetime varies by +- this share. */
    lifeJitter: number;
    /** Hard cap on slots per emitter. */
    maxCount: number;
    spawn: {
        shape: SpawnShape;
        /** Tiles (box: half extent, disc: radius). With `scaleWithLoc` it is a share of the loc's half size instead. */
        radius: number;
        /** Vertical spread in tiles (centred on `origin`). */
        height: number;
        scaleWithLoc: boolean;
    };
    /** Offset of the spawn centre from the loc's centre at ground level, [x, up, z] tiles (x, z follow the loc's rotation). */
    origin: [number, number, number];
    /** Initial velocity [x, up, z] tiles/s (x, z follow the loc's rotation) and its +- per-axis jitter. */
    velocity: [number, number, number];
    jitter: [number, number, number];
    /** Tiles/s^2, positive pulls down. */
    gravity: number;
    /** Wind drift in tiles/s at wind strength 1. */
    wind: number;
    /** A smooth wander: amplitude in tiles, frequency in Hz. */
    wobble: { amp: number; freq: number };
    /** Quad size in tiles at birth and at death, and its +- share of random variation. */
    size: [number, number];
    sizeJitter: number;
    /** 0xRRGGBB at birth and at death. */
    color: [number, number];
    /** Peak alpha, and the shares of the life spent fading in and out. */
    alpha: { peak: number; fadeIn: number; fadeOut: number };
    /** 0..1: brightens the colour past what blending alone would give, so it can bloom. */
    emissive: number;
    /** Blinking: cycles per second and 0..1 depth. */
    blink?: { rate: number; depth: number };
    /** Tiles from the camera past which the emitter is skipped. */
    range: number;
};

export const PARTICLE_PRESETS: Readonly<Record<string, ParticlePreset>> = {
    // slow drifting emissive dots that blink
    fireflies: {
        blend: "add",
        shape: "square",
        rate: 2.5,
        lifetime: 7,
        lifeJitter: 0.35,
        maxCount: 24,
        spawn: { shape: "box", radius: 1.6, height: 1.2, scaleWithLoc: false },
        origin: [0, 1.1, 0],
        velocity: [0, 0.04, 0],
        jitter: [0.1, 0.05, 0.1],
        gravity: 0,
        wind: 0.2,
        wobble: { amp: 0.35, freq: 0.22 },
        size: [0.1, 0.1],
        sizeJitter: 0.25,
        color: [0xd9ff7a, 0xa8ff5a],
        alpha: { peak: 1, fadeIn: 0.2, fadeOut: 0.25 },
        emissive: 0.9,
        blink: { rate: 0.55, depth: 0.9 },
        range: 34,
    },
    // soft large puffs rising and fading (the waterfall base)
    mist: {
        blend: "alpha",
        shape: "soft",
        rate: 2.2,
        lifetime: 5,
        lifeJitter: 0.3,
        maxCount: 24,
        spawn: { shape: "box", radius: 0.75, height: 0.25, scaleWithLoc: true },
        origin: [0, 0.35, -1.1],
        velocity: [0, 0.3, 0],
        jitter: [0.08, 0.1, 0.08],
        gravity: 0,
        wind: 0.5,
        wobble: { amp: 0.12, freq: 0.15 },
        size: [1.1, 2.6],
        sizeJitter: 0.25,
        color: [0xa8cfcc, 0xc4e0de],
        alpha: { peak: 0.36, fadeIn: 0.3, fadeOut: 0.55 },
        emissive: 0,
        range: 40,
    },
    // small fast droplets falling from the falls lip
    spray: {
        blend: "add",
        shape: "square",
        rate: 18,
        lifetime: 1.1,
        lifeJitter: 0.2,
        maxCount: 28,
        spawn: { shape: "box", radius: 0.42, height: 0.05, scaleWithLoc: true },
        origin: [0, 2.45, -0.15],
        velocity: [0, 0.15, -0.55],
        jitter: [0.12, 0.1, 0.2],
        gravity: 3.2,
        wind: 0.1,
        wobble: { amp: 0, freq: 0 },
        size: [0.09, 0.05],
        sizeJitter: 0.3,
        color: [0xd8f3ff, 0xaee3ff],
        alpha: { peak: 0.95, fadeIn: 0.05, fadeOut: 0.35 },
        emissive: 0.45,
        range: 30,
    },
    // slow golden motes
    pollen: {
        blend: "add",
        shape: "square",
        rate: 2,
        lifetime: 8,
        lifeJitter: 0.4,
        maxCount: 20,
        spawn: { shape: "box", radius: 1.3, height: 0.9, scaleWithLoc: false },
        origin: [0, 0.9, 0],
        velocity: [0.03, 0.07, 0.02],
        jitter: [0.05, 0.03, 0.05],
        gravity: 0,
        wind: 0.45,
        wobble: { amp: 0.22, freq: 0.3 },
        size: [0.06, 0.05],
        sizeJitter: 0.3,
        color: [0xffe28a, 0xffc94a],
        alpha: { peak: 0.9, fadeIn: 0.25, fadeOut: 0.3 },
        emissive: 0.6,
        range: 28,
    },
    // brief additive glints
    sparkle: {
        blend: "add",
        shape: "cross",
        rate: 4,
        lifetime: 0.9,
        lifeJitter: 0.3,
        maxCount: 8,
        spawn: { shape: "box", radius: 0.7, height: 0.8, scaleWithLoc: true },
        origin: [0, 0.8, 0],
        velocity: [0, 0.05, 0],
        jitter: [0, 0.03, 0],
        gravity: 0,
        wind: 0,
        wobble: { amp: 0, freq: 0 },
        size: [0.2, 0.02],
        sizeJitter: 0.3,
        color: [0xffffff, 0xfff3d6],
        alpha: { peak: 1, fadeIn: 0.12, fadeOut: 0.6 },
        emissive: 1,
        range: 26,
    },
    // a short ground puff kicked up by a footstep (vfx/interactive.ts spawns it one-shot; as a loc preset it loops as drifting dust)
    dust: {
        blend: "alpha",
        shape: "disc",
        rate: 14,
        lifetime: 0.55,
        lifeJitter: 0.3,
        maxCount: 8,
        spawn: { shape: "disc", radius: 0.1, height: 0.04, scaleWithLoc: false },
        origin: [0, 0.06, 0],
        velocity: [0, 0.55, 0],
        jitter: [0.7, 0.25, 0.7],
        gravity: 0.5,
        wind: 0.3,
        wobble: { amp: 0, freq: 0 },
        size: [0.13, 0.22],
        sizeJitter: 0.3,
        color: [0xd6c7a1, 0xb3a583],
        alpha: { peak: 0.7, fadeIn: 0.05, fadeOut: 0.45 },
        emissive: 0,
        range: 30,
    },
};

/** Stable order: the index of a preset is its slot in the GPU upload and in the batch list. */
export const PARTICLE_PRESET_NAMES: readonly string[] = Object.keys(PARTICLE_PRESETS);

const BLENDS: readonly string[] = ["add", "alpha"];
const SHAPES: readonly string[] = ["square", "disc", "soft", "cross"];
const SPAWNS: readonly string[] = ["point", "box", "disc"];
/** Authoring: letters, digits, `-` and `_`, 32 at most (VFX-AUTHORING.md). */
export const PARTICLE_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(isNum);
const isPair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(isNum);

/** Problems with a preset (an empty list when it is valid). Never throws. */
export function validatePreset(name: string, p: unknown): string[] {
    const out: string[] = [];
    const bad = (path: string, why: string) => out.push(`${name}: ${path} ${why}`);
    if (!PARTICLE_NAME_RE.test(name)) bad("name", "must be letters, digits, - or _ (32 at most)");
    if (!p || typeof p !== "object" || Array.isArray(p)) return [...out, `${name}: not an object`];
    const o = p as Record<string, any>;
    const range = (path: string, v: unknown, lo: number, hi: number) => {
        if (!isNum(v)) bad(path, "must be a number");
        else if (v < lo || v > hi) bad(path, `must be within ${lo}..${hi}`);
    };
    if (!BLENDS.includes(o.blend)) bad("blend", `must be one of ${BLENDS.join(", ")}`);
    if (!SHAPES.includes(o.shape)) bad("shape", `must be one of ${SHAPES.join(", ")}`);
    range("rate", o.rate, 0, 200);
    range("lifetime", o.lifetime, 0.1, 60);
    range("lifeJitter", o.lifeJitter, 0, 0.9);
    range("maxCount", o.maxCount, 1, 256);
    if (!o.spawn || typeof o.spawn !== "object") bad("spawn", "is missing");
    else {
        if (!SPAWNS.includes(o.spawn.shape)) bad("spawn.shape", `must be one of ${SPAWNS.join(", ")}`);
        range("spawn.radius", o.spawn.radius, 0, 16);
        range("spawn.height", o.spawn.height, 0, 16);
        if (typeof o.spawn.scaleWithLoc !== "boolean") bad("spawn.scaleWithLoc", "must be a boolean");
    }
    for (const k of ["origin", "velocity", "jitter"] as const) {
        if (!isVec3(o[k])) bad(k, "must be [x, y, z] numbers");
        else if (o[k].some((n: number) => Math.abs(n) > 64)) bad(k, "is out of range (64 at most)");
    }
    range("gravity", o.gravity, -32, 32);
    range("wind", o.wind, 0, 16);
    if (!o.wobble || typeof o.wobble !== "object") bad("wobble", "is missing");
    else {
        range("wobble.amp", o.wobble.amp, 0, 8);
        range("wobble.freq", o.wobble.freq, 0, 8);
    }
    if (!isPair(o.size)) bad("size", "must be [start, end]");
    else if (o.size.some((n: number) => n < 0 || n > 8)) bad("size", "must be within 0..8 tiles");
    range("sizeJitter", o.sizeJitter, 0, 0.9);
    if (!isPair(o.color)) bad("color", "must be [start, end] as 0xRRGGBB");
    else if (o.color.some((n: number) => !Number.isInteger(n) || n < 0 || n > 0xffffff)) bad("color", "must be 0xRRGGBB integers");
    if (!o.alpha || typeof o.alpha !== "object") bad("alpha", "is missing");
    else {
        range("alpha.peak", o.alpha.peak, 0, 1);
        range("alpha.fadeIn", o.alpha.fadeIn, 0, 1);
        range("alpha.fadeOut", o.alpha.fadeOut, 0, 1);
        if (isNum(o.alpha.fadeIn) && isNum(o.alpha.fadeOut) && o.alpha.fadeIn + o.alpha.fadeOut > 1.0001) bad("alpha", "fadeIn + fadeOut must not exceed 1");
    }
    range("emissive", o.emissive, 0, 1);
    if (o.blink !== undefined) {
        if (!o.blink || typeof o.blink !== "object") bad("blink", "must be an object");
        else {
            range("blink.rate", o.blink.rate, 0, 16);
            range("blink.depth", o.blink.depth, 0, 1);
        }
    }
    range("range", o.range, 1, 256);
    return out;
}

/** Validates the whole table; throws on the first bad preset (the built-ins are checked by a unit test). */
export function validatePresetTable(table: Readonly<Record<string, unknown>>): string[] {
    return Object.entries(table).flatMap(([n, p]) => validatePreset(n, p));
}

/** The preset index for a name, or -1. */
export function presetIndex(name: string): number {
    return Object.prototype.hasOwnProperty.call(PARTICLE_PRESETS, name) ? PARTICLE_PRESET_NAMES.indexOf(name) : -1;
}

/** Floats per preset in the GPU upload (9 vec4s, see packPreset). */
export const PRESET_VEC4S = 9;

const SHAPE_CODE: Record<ParticleShape, number> = { square: 0, disc: 1, soft: 2, cross: 3 };
const SPAWN_CODE: Record<SpawnShape, number> = { point: 0, box: 1, disc: 2 };

/** Packs a preset into 9 vec4s: the layout `u_p[]` in particleShaders.ts reads. */
export function packPreset(p: ParticlePreset, out: Float32Array = new Float32Array(PRESET_VEC4S * 4)): Float32Array {
    const rgb = (c: number, o: number) => {
        out[o] = ((c >> 16) & 255) / 255;
        out[o + 1] = ((c >> 8) & 255) / 255;
        out[o + 2] = (c & 255) / 255;
    };
    out.set([p.lifetime, p.lifeJitter, SPAWN_CODE[p.spawn.shape], p.spawn.radius], 0);
    out.set([p.spawn.height, p.spawn.scaleWithLoc ? 1 : 0, p.gravity, p.wind], 4);
    out.set([p.origin[0], p.origin[1], p.origin[2], p.wobble.amp], 8);
    out.set([p.velocity[0], p.velocity[1], p.velocity[2], p.wobble.freq], 12);
    out.set([p.jitter[0], p.jitter[1], p.jitter[2], p.sizeJitter], 16);
    out.set([p.size[0], p.size[1], p.alpha.peak, p.emissive], 20);
    out.set([p.alpha.fadeIn, p.alpha.fadeOut, p.blink?.rate ?? 0, p.blink?.depth ?? 0], 24);
    rgb(p.color[0], 28);
    out[31] = SHAPE_CODE[p.shape];
    rgb(p.color[1], 32);
    out[35] = 0;
    return out;
}

/** Slots (particles in flight) for an emitter: rate x lifetime x area, scaled by strength, within [1, maxCount]. */
export function slotCount(p: ParticlePreset, sizeX: number, sizeY: number, strength: number): number {
    const area = p.spawn.scaleWithLoc ? Math.max(1, Math.sqrt(Math.max(1, sizeX) * Math.max(1, sizeY))) : 1;
    const n = Math.round(p.rate * p.lifetime * area * Math.max(0, strength));
    return Math.max(0, Math.min(p.maxCount, n));
}

/** Conservative bounding radius (tiles) of an emitter's particles around its position, for frustum culling. */
export function emitterRadius(p: ParticlePreset, sizeX: number, sizeY: number): number {
    const S = p.spawn.scaleWithLoc ? Math.max(sizeX, sizeY, 1) * 0.5 : 1;
    const spawnR = p.spawn.shape === "point" ? 0 : p.spawn.radius * S * 1.42;
    const L = p.lifetime * (1 + p.lifeJitter);
    const travel =
        Math.hypot(Math.abs(p.velocity[0]) + p.jitter[0], Math.abs(p.velocity[1]) + p.jitter[1], Math.abs(p.velocity[2]) + p.jitter[2]) * L +
        0.5 * Math.abs(p.gravity) * L * L +
        p.wind * 2 * L +
        p.wobble.amp * 1.8;
    const originR = Math.hypot(p.origin[0], p.origin[1], p.origin[2]);
    return spawnR + p.spawn.height * 0.5 + travel + originR + Math.max(p.size[0], p.size[1]) * (1 + p.sizeJitter);
}
