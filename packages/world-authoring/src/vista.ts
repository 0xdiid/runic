// The vista (ADR 0016 §3): the non-walkable environment round an exterior room, derived from rules. A pure,
// deterministic function of the room (size, edge floors, edge heights, exits, `vista` {seed, sides, depth}) and
// the style pack's `vista` rules: same inputs, same tiles and locs, so on chain an exterior room carries a seed
// and four biome names, never the tiles. No node imports: the editor's stage can run it too.
//
// Geometry: an exterior room owns the 3 x 3 block of map squares round its own square. Block tiles are
// 0..191 on both axes; the room's own square is 64..127; the room's south-west tile is (64 + originX,
// 64 + originY). Every block tile outside the room gets a ground (underlay, optional overlay, height); scenery
// locs are scattered out to `depth` tiles (Chebyshev) from the room. Nothing here is walkable (the build sets
// the blocked-floor flag; the walk is clamped to the room's bounds anyway).

export const BLOCK_SQUARES = 3;
export const BLOCK = 64 * BLOCK_SQUARES;
/** Default depth of the vista's scenery in tiles: the open-air draw distance (runecopy moo/sky.ts). */
export const VISTA_DEPTH = 40;

export type Side = "north" | "east" | "south" | "west";
export const SIDES: Side[] = ["north", "east", "south", "west"];

/** `room.json` `vista`. */
export type VistaSpec = {
    /** 0..2^32-1; a new seed re-rolls the scatter and the noise */
    seed: number;
    /** biome per side (names from the pack's `vista.biomes`) */
    sides: Record<Side, string>;
    /** scenery out to this many tiles (default VISTA_DEPTH) */
    depth?: number;
    /** the style pack whose rules it uses (default "adventure") */
    pack?: string;
};

/** A piecewise-linear curve over distance from the room: [[d, value], ...], d ascending; flat beyond the ends. */
export type Curve = Array<[number, number]>;

export type Scatter = {
    /** library keys (NORMAL shape); one is picked per tile by hash */
    objects: string[];
    /** probability per tile by distance */
    density: Curve;
    /**
     * built things stand in rows: only tiles on a lattice `every` tiles apart, counted from the room's south-west
     * corner (`at` shifts it), and every one faces the same way
     */
    grid?: { every: number; at?: [number, number] };
    /** the underlay under each one placed (a pool of light under a lamp) */
    under?: string;
};

export type Biome = {
    name: string;
    note?: string;
    /** the underlay everywhere unless a patch or band says otherwise */
    ground: string;
    /** noise patches: where value noise at `scale` tiles is over `above`, this floor */
    patches?: Array<{ floor: string; above: number; scale: number }>;
    /** distance bands (wobbled by noise of `wobble` tiles): an underlay, or an overlay drawn over the ground */
    bands?: Array<{ from: number; to?: number; floor: string; wobble?: number }>;
    /** terrain height in units of 8 by distance, plus value noise of amplitude `noise` at `scale` tiles */
    height?: { curve: Curve; noise?: number; scale?: number };
    scatter?: Scatter[];
    /** a wall object along the room's edge (a fence line), on the first ring, facing the room; gaps at exits */
    edge?: { object: string };
    /** no path runs on from an exit on this side (a door in a wall, with nothing natural beyond it) */
    noPath?: boolean;
};

export type VistaRules = {
    /** default scenery depth for this pack */
    depth?: number;
    /** how many tiles the room's edge floors continue outward (plus noise) */
    continueEdge?: number;
    /** the floor of a path continuing an exit into the vista */
    path?: string;
    biomes: Record<string, Biome>;
};

/** What the generator needs to know of a library object. */
export type VistaObject = { sizeX?: number; sizeY?: number; shapes: number[] };

export type VistaTile = { under: string; over?: string; height: number };
export type VistaLoc = { object: string; x: number; y: number; rot: 0 | 1 | 2 | 3; shape: number };

export type Vista = {
    /** block tile of the room's south-west tile */
    roomX: number;
    roomY: number;
    w: number;
    h: number;
    /** BLOCK x BLOCK, index x * BLOCK + y; undefined inside the room */
    tiles: Array<VistaTile | undefined>;
    /** scenery in block tiles (NORMAL footprints wholly outside the room, edge walls on the first ring) */
    locs: VistaLoc[];
};

/** The parts of a room the vista reads (structurally the cache-build / editor Room). */
export type VistaRoom = {
    size: { w: number; h: number };
    region?: { originX: number; originY: number };
    floor: { default: string; tiles?: Record<string, string> };
    heights?: Record<string, number>;
    exits: Array<{ x: number; y: number; facing: Side }>;
    outdoor?: { ground?: string };
    vista?: VistaSpec;
};

const SHAPE_WALL = 0;
const SHAPE_NORMAL = 10;
const ROT_OF: Record<Side, 0 | 1 | 2 | 3> = { west: 0, north: 1, east: 2, south: 3 };
const OPPOSITE: Record<Side, Side> = { north: "south", south: "north", east: "west", west: "east" };
const STEP: Record<Side, [number, number]> = { north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0] };

// ------------------------------------------------------------------ deterministic noise

/** 32-bit integer hash of (seed, x, y, salt) to [0, 1). Integer ops only: identical everywhere. */
export function hash01(seed: number, x: number, y: number, salt: number): number {
    let h = (seed ^ Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1)) | 0;
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1) at lattice spacing `scale` tiles. */
export function valueNoise(seed: number, x: number, y: number, scale: number, salt: number): number {
    const s = Math.max(1, scale);
    const fx = x / s;
    const fy = y / s;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = hash01(seed, x0, y0, salt);
    const b = hash01(seed, x0 + 1, y0, salt);
    const c = hash01(seed, x0, y0 + 1, salt);
    const d = hash01(seed, x0 + 1, y0 + 1, salt);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

export function curveAt(c: Curve | undefined, d: number): number {
    if (!c?.length) return 0;
    if (d <= c[0][0]) return c[0][1];
    for (let i = 1; i < c.length; i++) {
        if (d <= c[i][0]) {
            const [d0, v0] = c[i - 1];
            const [d1, v1] = c[i];
            return d1 === d0 ? v1 : v0 + ((v1 - v0) * (d - d0)) / (d1 - d0);
        }
    }
    return c[c.length - 1][1];
}

// ------------------------------------------------------------------ the generator

/** Problems with a vista spec against the rules and the library: empty means it builds. */
export function vistaIssues(spec: VistaSpec, rules: VistaRules | undefined, object: (key: string) => VistaObject | undefined, floors: Record<string, { kind: string }>): string[] {
    const out: string[] = [];
    if (!rules) return [`the style pack "${spec.pack ?? "adventure"}" has no vista rules`];
    for (const side of SIDES) {
        const b = spec.sides[side];
        if (!rules.biomes[b]) out.push(`vista.sides.${side}: no biome "${b}" (have ${Object.keys(rules.biomes).join(", ")})`);
    }
    for (const [name, b] of Object.entries(rules.biomes)) {
        const floorsUsed = [b.ground, ...(b.patches ?? []).map((p) => p.floor), ...(b.bands ?? []).map((p) => p.floor)];
        for (const f of floorsUsed) if (!floors[f]) out.push(`biome ${name}: unknown floor "${f}"`);
        if (floors[b.ground] && floors[b.ground].kind !== "underlay") out.push(`biome ${name}: ground "${b.ground}" is not an underlay`);
        for (const s of b.scatter ?? []) for (const k of s.objects) {
            const o = object(k);
            if (!o) out.push(`biome ${name}: unknown object "${k}"`);
            else if (!o.shapes.includes(SHAPE_NORMAL)) out.push(`biome ${name}: "${k}" is not a NORMAL (free-standing) object`);
        }
        if (b.edge) {
            const o = object(b.edge.object);
            if (!o) out.push(`biome ${name}: unknown edge object "${b.edge.object}"`);
            else if (!o.shapes.includes(SHAPE_WALL)) out.push(`biome ${name}: edge object "${b.edge.object}" is not a wall`);
        }
    }
    if (rules.path && !floors[rules.path]) out.push(`vista path floor "${rules.path}" is unknown`);
    return out;
}

/**
 * Generate the vista of an exterior room. `floors` tells underlays from overlays (floors.ts floorTypes); `object`
 * resolves a library key. Throws when the room has no vista or no region.
 */
export function generateVista(room: VistaRoom, rules: VistaRules, object: (key: string) => VistaObject | undefined, floors: Record<string, { kind: string; blocked?: boolean; water?: boolean }>): Vista {
    const spec = room.vista;
    if (!spec) throw new Error("generateVista: the room has no vista");
    const origin = room.region ?? { originX: Math.floor((64 - room.size.w) / 2), originY: Math.floor((64 - room.size.h) / 2) };
    const { w, h } = room.size;
    const rx = 64 + origin.originX;
    const ry = 64 + origin.originY;
    const seed = spec.seed >>> 0;
    const depth = Math.max(4, Math.min(64, spec.depth ?? rules.depth ?? VISTA_DEPTH));
    const contEdge = rules.continueEdge ?? 3;
    const pathFloor = rules.path ?? "path";
    const inRoom = (x: number, y: number) => x >= rx && x < rx + w && y >= ry && y < ry + h;
    const floorAt = (lx: number, ly: number) => room.floor.tiles?.[`${lx},${ly}`] ?? room.floor.default;
    const heightAt = (lx: number, ly: number) => room.heights?.[`${lx},${ly}`] ?? 0;
    const tiles: Array<VistaTile | undefined> = new Array(BLOCK * BLOCK);

    // geometry of one outside tile: distance (Chebyshev ring, 1 = touching the room), the side it is beyond
    // (corners split by a noisy diagonal) and the room's nearest edge tile (local)
    const geo = (x: number, y: number) => {
        const dx = x < rx ? rx - x : x >= rx + w ? x - (rx + w - 1) : 0;
        const dy = y < ry ? ry - y : y >= ry + h ? y - (ry + h - 1) : 0;
        const d = Math.max(dx, dy);
        let side: Side;
        if (dx === 0) side = y < ry ? "south" : "north";
        else if (dy === 0) side = x < rx ? "west" : "east";
        else {
            const j = (valueNoise(seed, x, y, 5, 11) - 0.5) * 6;
            side = dx + j > dy ? (x < rx ? "west" : "east") : y < ry ? "south" : "north";
        }
        const ex = Math.min(Math.max(x, rx), rx + w - 1) - rx;
        const ey = Math.min(Math.max(y, ry), ry + h - 1) - ry;
        return { d, side, ex, ey };
    };

    // exit paths: from each exit tile outward, wobbling, 60% of the depth; scenery keeps a tile off them
    const path = new Set<number>();
    const nearPath = new Set<number>();
    room.exits.forEach((e, i) => {
        if (rules.biomes[spec.sides[e.facing]]?.noPath) return;
        const [sx, sy] = STEP[e.facing];
        const along = sx === 0; // a north / south exit's path wobbles in x
        const add = (s: number, lateral: number) => {
            const qx = rx + e.x + sx * s + (along ? lateral : 0);
            const qy = ry + e.y + sy * s + (along ? 0 : lateral);
            if (qx >= 0 && qy >= 0 && qx < BLOCK && qy < BLOCK && !inRoom(qx, qy)) path.add(qx * BLOCK + qy);
        };
        let lateral = 0;
        const len = Math.round(depth * 0.6);
        for (let s = 1; s <= len; s++) {
            const prev = lateral;
            if (s > 3 && s % 3 === 0) lateral = Math.max(-4, Math.min(4, lateral + Math.round((hash01(seed, i, s, 23) - 0.5) * 2.4)));
            // a sideways step keeps the path joined edge to edge
            if (lateral !== prev) for (let l = prev; l !== lateral; l += Math.sign(lateral - prev)) add(s, l);
            add(s, lateral);
        }
    });
    for (const k of path) {
        const qx = Math.floor(k / BLOCK);
        const qy = k % BLOCK;
        for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) nearPath.add((qx + ax) * BLOCK + qy + ay);
    }

    // ground and height
    const water = new Set<number>();
    for (let x = 0; x < BLOCK; x++) {
        for (let y = 0; y < BLOCK; y++) {
            if (inRoom(x, y)) continue;
            const { d, side, ex, ey } = geo(x, y);
            const biome = rules.biomes[spec.sides[side]];
            if (!biome) throw new Error(`vista: no biome "${spec.sides[side]}"`);
            let under = biome.ground;
            let over: string | undefined;
            for (const p of biome.patches ?? []) if (valueNoise(seed, x, y, p.scale, 31) > p.above) under = p.floor;
            for (const b of biome.bands ?? []) {
                const wob = (valueNoise(seed, x, y, 4, 41) - 0.5) * 2 * (b.wobble ?? 1.5);
                const dd = d + wob;
                if (dd >= b.from && (b.to === undefined || dd < b.to)) {
                    if (floors[b.floor]?.kind === "underlay") under = b.floor;
                    else over = b.floor;
                }
            }
            // the room's edge floor continues a few tiles out (underlays; the ground under an overlay edge)
            const edge = floorAt(ex, ey);
            const reach = contEdge + Math.floor(valueNoise(seed, x, y, 3, 51) * 3);
            if (d <= reach && !floors[edge]?.blocked) {
                if (floors[edge]?.kind === "underlay") {
                    under = edge;
                    over = undefined;
                } else if (d <= 1 && over === undefined) {
                    under = room.outdoor?.ground ?? under;
                }
            }
            // water at the edge continues as water (a pond or river meeting the boundary)
            if (floors[edge]?.blocked && floors[edge]?.kind !== "underlay" && d <= reach) over = edge;
            const k = x * BLOCK + y;
            if (path.has(k)) over = floors[floorAt(ex, ey)]?.kind === "overlay" && !floors[floorAt(ex, ey)]?.blocked ? floorAt(ex, ey) : pathFloor;
            if (over && floors[over]?.blocked && floors[over]?.water) water.add(k);
            // height: the edge tile's height fading out, plus the biome's curve and noise; flat water
            const fade = Math.max(0, 1 - d / 6);
            let height = heightAt(ex, ey) * fade + curveAt(biome.height?.curve, d);
            if (biome.height?.noise) height += (valueNoise(seed, x, y, biome.height.scale ?? 6, 61) - 0.5) * 2 * biome.height.noise * Math.min(1, d / 4);
            if (water.has(k)) height = Math.min(height, heightAt(ex, ey) * fade);
            if (path.has(k)) height *= 0.6;
            tiles[k] = { under, ...(over ? { over } : {}), height: Math.max(0, Math.min(255, Math.round(height))) };
        }
    }
    // smooth heights once so neighbouring biomes and the room's edge meet without steps (fixed order, reads the
    // unsmoothed values)
    const raw = tiles.map((t) => t?.height ?? 0);
    for (let x = 1; x < BLOCK - 1; x++) {
        for (let y = 1; y < BLOCK - 1; y++) {
            const t = tiles[x * BLOCK + y];
            if (!t) continue;
            let sum = 0;
            let n = 0;
            for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) {
                const q = (x + ax) * BLOCK + y + ay;
                sum += tiles[q] ? raw[q] : heightAt(Math.min(Math.max(x + ax - rx, 0), w - 1), Math.min(Math.max(y + ay - ry, 0), h - 1));
                n++;
            }
            if (!water.has(x * BLOCK + y)) t.height = Math.round(sum / n);
        }
    }

    // scenery: fixed tile order, one roll per tile per scatter rule, footprints wholly outside the room and free
    const taken = new Set<number>();
    const locs: VistaLoc[] = [];
    const exitTiles = new Set(room.exits.map((e) => `${e.x},${e.y}`));
    for (let x = 0; x < BLOCK; x++) {
        for (let y = 0; y < BLOCK; y++) {
            if (inRoom(x, y)) continue;
            const { d, side, ex, ey } = geo(x, y);
            const biome = rules.biomes[spec.sides[side]];
            // the edge line (a fence) on the first ring's straight runs, facing the room, open at exits
            if (biome.edge && d === 1) {
                const straight = (x >= rx && x < rx + w) || (y >= ry && y < ry + h);
                if (straight && !exitTiles.has(`${ex},${ey}`) && !path.has(x * BLOCK + y)) locs.push({ object: biome.edge.object, x, y, rot: ROT_OF[OPPOSITE[side]], shape: SHAPE_WALL });
            }
            if (d > depth) continue;
            const k = x * BLOCK + y;
            if (taken.has(k) || water.has(k) || nearPath.has(k)) continue;
            (biome.scatter ?? []).some((s, si) => {
                if (s.grid) {
                    const n = Math.max(1, s.grid.every), on = (v: number, at: number) => (((v - at) % n) + n) % n === 0;
                    if (!on(x - rx, s.grid.at?.[0] ?? 0) || !on(y - ry, s.grid.at?.[1] ?? 0)) return false;
                }
                if (hash01(seed, x, y, 101 + si) >= curveAt(s.density, d)) return false;
                const key = s.objects[Math.floor(hash01(seed, x, y, 201 + si) * s.objects.length)];
                const o = object(key);
                if (!o || !o.shapes.includes(SHAPE_NORMAL)) return false;
                const rot = s.grid ? 0 : (Math.floor(hash01(seed, x, y, 301 + si) * 4) as 0 | 1 | 2 | 3);
                let sx = o.sizeX ?? 1;
                let sy = o.sizeY ?? 1;
                if (rot === 1 || rot === 3) [sx, sy] = [sy, sx];
                const cells: number[] = [];
                for (let ax = 0; ax < sx; ax++) for (let ay = 0; ay < sy; ay++) {
                    const qx = x + ax;
                    const qy = y + ay;
                    const q = qx * BLOCK + qy;
                    if (qx >= BLOCK || qy >= BLOCK || inRoom(qx, qy) || taken.has(q) || water.has(q) || nearPath.has(q)) return false;
                    cells.push(q);
                }
                // the edge fence owns the first ring
                if (biome.edge && d === 1) return false;
                for (const q of cells) taken.add(q);
                if (s.under) for (const q of cells) if (tiles[q]) tiles[q] = { ...tiles[q]!, under: s.under, over: undefined };
                locs.push({ object: key, x, y, rot, shape: SHAPE_NORMAL });
                return true;
            });
        }
    }
    return { roomX: rx, roomY: ry, w, h, tiles, locs };
}
