// Overlap checker for generated models: the "duplicate inside another" artifact. The client depth-tests
// every face (apps/client/render/render/frame/render.ts:524) and per-face priority only adds a 0.001
// view-space bias masked to 3 bits (render/shaders/main.vert.glsl:154-161), so two faces in one plane
// z-fight, and interpenetrating volumes share Gouraud vertices and leak interior faces. Three checks:
//
// 1. per model: any two triangles that are coplanar and overlap with positive area (either facing);
// 2. per model: any two recorded primitive volumes (box, bevelled box, cylinder) whose interiors intersect;
// 3. per placed scene: the same coplanar test across different placements, with every placement moved
//    where the client draws it (LocModelLoader rotation/mirror, SceneBuilder.addLoc corner pieces and
//    the wall decoration displacement taken from the wall loc on that tile), plus faces lying in the
//    floor plane (y = 0, where the carpet overlay is drawn).

import type { Mesh } from "./model.ts";

export type Vec = [number, number, number];
/** `soft`: a reshaped or organic DSL part (blob, taper/lean/yaw) that may sink into its neighbours, as stock models do */
export type Volume = { label: string; min: Vec; max: Vec; soft?: boolean };
export type Offender = { kind: "coplanar" | "volume" | "floor"; where: string; detail: string };

type Tri = { p: [Vec, Vec, Vec]; n: Vec; d: number; tag: string };

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function makeTri(p: [Vec, Vec, Vec], tag: string): Tri | undefined {
    const n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    const len = Math.hypot(n[0], n[1], n[2]);
    if (len < 1e-6) return undefined;
    const u: Vec = [n[0] / len, n[1] / len, n[2] / len];
    return { p, n: u, d: dot(u, p[0]), tag };
}

type P2 = [number, number];
const area2 = (poly: P2[]): number => {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
        const [x0, y0] = poly[i];
        const [x1, y1] = poly[(i + 1) % poly.length];
        a += x0 * y1 - x1 * y0;
    }
    return a / 2;
};

/** Sutherland-Hodgman clip of `subject` by the convex CCW polygon `clip`. */
function clipPoly(subject: P2[], clip: P2[]): P2[] {
    let out = subject;
    for (let i = 0; i < clip.length && out.length; i++) {
        const a = clip[i];
        const b = clip[(i + 1) % clip.length];
        const inside = (p: P2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-9;
        const input = out;
        out = [];
        for (let j = 0; j < input.length; j++) {
            const cur = input[j];
            const prev = input[(j + input.length - 1) % input.length];
            const ci = inside(cur);
            const pi = inside(prev);
            if (ci !== pi) {
                const dx = cur[0] - prev[0];
                const dy = cur[1] - prev[1];
                const den = (b[0] - a[0]) * dy - (b[1] - a[1]) * dx;
                const t = den === 0 ? 0 : ((b[1] - a[1]) * (prev[0] - a[0]) - (b[0] - a[0]) * (prev[1] - a[1])) / den;
                out.push([prev[0] + t * dx, prev[1] + t * dy]);
            }
            if (ci) out.push(cur);
        }
    }
    return out;
}

const sameVerts = (a: Tri, b: Tri): boolean => {
    const key = (v: Vec) => v.map((c) => Math.round(c)).join(",");
    const sa = a.p.map(key).sort().join("|");
    const sb = b.p.map(key).sort().join("|");
    return sa === sb;
};

/** Coplanar (within `eps` units) and overlapping with more than `minArea` square units. */
export function coplanarOverlap(a: Tri, b: Tri, eps = 0.6, minArea = 1): number {
    if (Math.abs(dot(a.n, b.n)) < 0.9995) return 0;
    const sign = dot(a.n, b.n) > 0 ? 1 : -1;
    if (Math.abs(a.d - sign * b.d) > eps) return 0;
    if (sign < 0 && sameVerts(a, b)) return 0; // a deliberately double-sided face (glass, leaves)
    const ax = Math.abs(a.n[0]);
    const ay = Math.abs(a.n[1]);
    const az = Math.abs(a.n[2]);
    const drop = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    const to2 = (v: Vec): P2 => (drop === 0 ? [v[1], v[2]] : drop === 1 ? [v[0], v[2]] : [v[0], v[1]]);
    const ccw = (t: Tri): P2[] => {
        const poly = t.p.map(to2);
        return area2(poly) < 0 ? poly.reverse() : poly;
    };
    const inter = clipPoly(ccw(a), ccw(b));
    if (inter.length < 3) return 0;
    const area = Math.abs(area2(inter));
    return area > minArea ? area : 0;
}

function trisOf(mesh: Mesh, tag: string, xf: (v: Vec) => Vec = (v) => v, flip = false): Tri[] {
    const out: Tri[] = [];
    mesh.faces.forEach((f, i) => {
        const p = [xf(mesh.vertices[f.a] as Vec), xf(mesh.vertices[f.b] as Vec), xf(mesh.vertices[f.c] as Vec)] as [Vec, Vec, Vec];
        const t = makeTri(flip ? [p[0], p[2], p[1]] : p, `${tag}#${i}`);
        if (t) out.push(t);
    });
    return out;
}

export function modelOffenders(key: string, mesh: Mesh, volumes: Volume[] = []): Offender[] {
    const out: Offender[] = [];
    const tris = trisOf(mesh, key);
    for (let i = 0; i < tris.length; i++) {
        for (let j = i + 1; j < tris.length; j++) {
            const area = coplanarOverlap(tris[i], tris[j]);
            if (area) out.push({ kind: "coplanar", where: key, detail: `faces ${tris[i].tag.split("#")[1]} and ${tris[j].tag.split("#")[1]} share a plane (${area.toFixed(0)} sq units)` });
        }
    }
    for (let i = 0; i < volumes.length; i++) {
        for (let j = i + 1; j < volumes.length; j++) {
            const a = volumes[i];
            const b = volumes[j];
            if (a.soft || b.soft) continue;
            const ov = [0, 1, 2].map((k) => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]));
            if (ov.every((o) => o > 0.5)) out.push({ kind: "volume", where: key, detail: `${a.label} and ${b.label} intersect (${ov.map((o) => o.toFixed(0)).join(" x ")})` });
        }
    }
    return out;
}

// --- scene ---

export type ScenePlacement = {
    key: string;
    mesh: Mesh;
    /** world tile */
    x: number;
    y: number;
    shape: number;
    rotation: number;
    sizeX: number;
    sizeY: number;
};

/** ModelData.rotate90/180/270 (x' = z, z' = -x for one quarter turn), on model coordinates. */
export function rotateModel(v: Vec, r: number): Vec {
    const [x, y, z] = v;
    switch (r & 3) {
        case 1: return [z, y, -x];
        case 2: return [-x, y, -z];
        case 3: return [-z, y, x];
        default: return [x, y, z];
    }
}

const DISPLACEMENT_X = [1, 0, -1, 0];
const DISPLACEMENT_Y = [0, -1, 0, 1];

/**
 * Where the client draws one placement: one transform per copy of the model (two for a WALL_CORNER), model
 * coordinates to world units (x east, y down, z north), and whether the copy's winding flips (mirrored).
 */
export function placementTransforms(pl: ScenePlacement, wallDisplacementAt: (x: number, y: number) => number): Array<{ xf: (v: Vec) => Vec; flip: boolean; part: string }> {
    let sx = pl.sizeX;
    let sy = pl.sizeY;
    if (pl.rotation === 1 || pl.rotation === 3) [sx, sy] = [sy, sx];
    const cx = pl.x * 128 + sx * 64;
    const cz = pl.y * 128 + sy * 64;
    const place = (mirror: boolean, r: number, dx = 0, dz = 0) => (v: Vec): Vec => {
        const m: Vec = mirror ? [v[0], v[1], -v[2]] : v;
        const q = rotateModel(m, r);
        return [q[0] + cx + dx, q[1], q[2] + cz + dz];
    };
    if (pl.shape === 2) {
        // SceneBuilder.addLoc WALL_CORNER: (rotation + 4) is drawn mirrored (LocModelLoader), then rotation + 1
        return [
            { xf: place(true, pl.rotation), flip: true, part: "a" },
            { xf: place(false, (pl.rotation + 1) & 3), flip: false, part: "b" },
        ];
    }
    if (pl.shape === 4) {
        const d = wallDisplacementAt(pl.x, pl.y);
        return [{ xf: place(false, pl.rotation, d * DISPLACEMENT_X[pl.rotation & 3], d * DISPLACEMENT_Y[pl.rotation & 3]), flip: false, part: "" }];
    }
    return [{ xf: place(false, pl.rotation), flip: false, part: "" }];
}

/** Every face of every placement where the client draws it: x east, y down, z north, in world units. */
export function placedTris(placements: ScenePlacement[], wallDisplacementAt: (x: number, y: number) => number): Tri[] {
    const tris: Tri[] = [];
    placements.forEach((pl, idx) => {
        const tag = `${pl.key}@${pl.x},${pl.y}/s${pl.shape}r${pl.rotation}[${idx}]`;
        for (const t of placementTransforms(pl, wallDisplacementAt)) tris.push(...trisOf(pl.mesh, tag + t.part, t.xf, t.flip));
    });
    return tris;
}

export function sceneOffenders(placements: ScenePlacement[], wallDisplacementAt: (x: number, y: number) => number): Offender[] {
    const tris = placedTris(placements, wallDisplacementAt);
    const out: Offender[] = [];
    const owner = (t: Tri) => t.tag.split("#")[0].replace(/[ab]$/, "");
    // the floor (carpet overlay at height 0)
    for (const t of tris) {
        if (Math.abs(t.n[1]) > 0.9995 && t.p.every((v) => Math.abs(v[1]) < 0.6)) {
            out.push({ kind: "floor", where: owner(t), detail: `face ${t.tag.split("#")[1]} lies in the floor plane` });
        }
    }
    // spatial buckets of one tile
    const buckets = new Map<string, number[]>();
    tris.forEach((t, i) => {
        const xs = t.p.map((v) => v[0]);
        const zs = t.p.map((v) => v[2]);
        for (let bx = Math.floor(Math.min(...xs) / 128); bx <= Math.floor(Math.max(...xs) / 128); bx++) {
            for (let bz = Math.floor(Math.min(...zs) / 128); bz <= Math.floor(Math.max(...zs) / 128); bz++) {
                const k = `${bx},${bz}`;
                const list = buckets.get(k) ?? [];
                list.push(i);
                buckets.set(k, list);
            }
        }
    });
    const seen = new Set<string>();
    for (const list of buckets.values()) {
        for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
                const a = tris[list[i]];
                const b = tris[list[j]];
                const oa = owner(a);
                const ob = owner(b);
                if (oa === ob) continue; // within one placement: the model check (corner halves are checked below)
                const pair = list[i] < list[j] ? `${list[i]}-${list[j]}` : `${list[j]}-${list[i]}`;
                if (seen.has(pair)) continue;
                seen.add(pair);
                const area = coplanarOverlap(a, b);
                if (area) out.push({ kind: "coplanar", where: `${oa} vs ${ob}`, detail: `${area.toFixed(0)} sq units` });
            }
        }
    }
    // the two halves of a corner piece against each other
    const halves = new Map<string, { a: Tri[]; b: Tri[] }>();
    for (const t of tris) {
        const m = /^(.*\/s2r\d\[\d+\])([ab])#/.exec(t.tag);
        if (!m) continue;
        const h = halves.get(m[1]) ?? { a: [], b: [] };
        h[m[2] as "a" | "b"].push(t);
        halves.set(m[1], h);
    }
    for (const [tag, h] of halves) {
        let n = 0;
        for (const a of h.a) for (const b of h.b) if (coplanarOverlap(a, b)) n++;
        if (n) out.push({ kind: "coplanar", where: `${tag} (corner halves)`, detail: `${n} overlapping face pairs` });
    }
    return out;
}
