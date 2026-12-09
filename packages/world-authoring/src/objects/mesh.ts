// Low-poly primitives in RS model space (docs/assets/STYLE.md): units of 1/128 tile, x east, y DOWN
// (negative is up, floor at 0), z north. Every face is emitted with the vertex order that makes the
// client's lighting normal, cross(b - a, c - a) (ModelData.calculateVertexNormals), point outward; the
// renderer culls back faces, so this is also the visible side.

import type { Face, Mesh } from "../model.ts";

export type V3 = [number, number, number];

export type FaceKey = "top" | "bottom" | "px" | "nx" | "pz" | "nz";
export type Inset = { u0: number; u1: number; v0: number; v1: number; style: FaceStyle };
export type BoxStyle = { top?: FaceStyle; bottom?: FaceStyle; side?: FaceStyle; px?: FaceStyle; nx?: FaceStyle; pz?: FaceStyle; nz?: FaceStyle };

export type FaceStyle = {
    color: number;
    /** 1 = flat shaded (its own normal); default 0 = Gouraud with shared vertex normals */
    flat?: boolean;
    priority?: number;
    alpha?: number;
};

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export class MeshBuilder {
    readonly vertices: V3[] = [];
    readonly faces: Face[] = [];
    /** primitive volumes, for the overlap checker (overlap.ts) */
    readonly volumes: Array<{ label: string; min: V3; max: V3; soft?: boolean }> = [];
    /** per vertex: shared by position (Gouraud across faces) or private (double-sided panes) */
    readonly sharedFlags: boolean[] = [];
    private readonly index = new Map<string, number>();

    private recordVolume(kind: string, min: V3, max: V3): void {
        this.volumes.push({ label: `${kind}[${min.join(",")} .. ${max.join(",")}]`, min, max });
    }

    /**
     * Appends a part built in its own builder, its vertices passed through `xf` first (taper, lean, yaw: DSL
     * shape modifiers). Shared vertices join this builder's shared vertices at the same position, so Gouraud
     * normals still blend across touching parts. The part's volumes are recorded `soft`: a reshaped or organic
     * part may sink into its neighbours (the OSRS way); the per-triangle coplanar check still applies.
     */
    merge(part: MeshBuilder, xf: (v: V3) => V3 = (v) => v): void {
        const map = part.vertices.map((v, i) => this.vertex(xf(v), part.sharedFlags[i]));
        for (const f of part.faces) {
            const g = { ...f, a: map[f.a], b: map[f.b], c: map[f.c] };
            if (g.a === g.b || g.b === g.c || g.a === g.c) continue;
            this.faces.push(g);
        }
        for (const vol of part.volumes) this.volumes.push({ ...vol, soft: true });
    }

    /** Adds a vertex, sharing an existing one at the same position (Gouraud shading across faces). */
    vertex(p: V3, shared = true): number {
        const r: V3 = [Math.round(p[0]) || 0, Math.round(p[1]) || 0, Math.round(p[2]) || 0]; // `|| 0` folds -0
        const key = r.join(",");
        if (shared) {
            const i = this.index.get(key);
            if (i !== undefined) return i;
        }
        const i = this.vertices.push(r) - 1;
        this.sharedFlags.push(shared);
        if (shared) this.index.set(key, i);
        return i;
    }

    /** Triangle a,b,c with `outward` the side that faces the viewer; the winding is fixed to match. */
    tri(a: V3, b: V3, c: V3, outward: V3, s: FaceStyle, shared = true): void {
        const n = cross(sub(b, a), sub(c, a));
        if (dot(n, outward) < 0) [b, c] = [c, b];
        const f: Face = { a: this.vertex(a, shared), b: this.vertex(b, shared), c: this.vertex(c, shared), color: s.color };
        if (f.a === f.b || f.b === f.c || f.a === f.c) return; // collapsed (e.g. the end of a tapered strip)
        if (s.flat) f.renderType = 1;
        if (s.priority !== undefined) f.priority = s.priority;
        if (s.alpha) f.alpha = s.alpha;
        this.faces.push(f);
    }

    /** Quad p0..p3 in ring order, split along p0-p2. */
    quad(p0: V3, p1: V3, p2: V3, p3: V3, outward: V3, s: FaceStyle, shared = true): void {
        this.tri(p0, p1, p2, outward, s, shared);
        this.tri(p0, p2, p3, outward, s, shared);
    }

    /** A quad visible from both sides (glass, leaves). */
    quad2(p0: V3, p1: V3, p2: V3, p3: V3, s: FaceStyle): void {
        const n = cross(sub(p1, p0), sub(p2, p0));
        this.quad(p0, p1, p2, p3, n, s, false);
        this.quad(p0, p1, p2, p3, [-n[0], -n[1], -n[2]], s, false);
    }

    /**
     * Axis-aligned rectangle face split into non-overlapping cells, so insets (screens, drawers,
     * letters) share the plane of the face instead of lying on top of it (coplanar faces z-fight in the
     * client's depth test). axis: the normal axis (0 x, 1 y, 2 z); sign: the outward direction;
     * (u, v) = (z, y) on an x face, (x, z) on a y face, (x, y) on a z face. Later insets win; cells of
     * one style are merged along each row.
     */
    panel(axis: 0 | 1 | 2, at: number, sign: 1 | -1, u0: number, u1: number, v0: number, v1: number, base: FaceStyle, insets: Inset[] = [], shared = true): void {
        const [ua, ub] = u0 < u1 ? [u0, u1] : [u1, u0];
        const [va, vb] = v0 < v1 ? [v0, v1] : [v1, v0];
        const clampU = (u: number) => Math.min(ub, Math.max(ua, u));
        const clampV = (v: number) => Math.min(vb, Math.max(va, v));
        const us = [...new Set([ua, ub, ...insets.flatMap((i) => [clampU(i.u0), clampU(i.u1)])])].sort((a, b) => a - b);
        const vs = [...new Set([va, vb, ...insets.flatMap((i) => [clampV(i.v0), clampV(i.v1)])])].sort((a, b) => a - b);
        const pt = (u: number, v: number): V3 => (axis === 0 ? [at, v, u] : axis === 1 ? [u, at, v] : [u, v, at]);
        const out: V3 = axis === 0 ? [sign, 0, 0] : axis === 1 ? [0, sign, 0] : [0, 0, sign];
        const styleAt = (u: number, v: number): FaceStyle => {
            let st = base;
            for (const i of insets) {
                if (u > Math.min(i.u0, i.u1) && u < Math.max(i.u0, i.u1) && v > Math.min(i.v0, i.v1) && v < Math.max(i.v0, i.v1)) st = i.style;
            }
            return st;
        };
        for (let j = 0; j + 1 < vs.length; j++) {
            const vm = (vs[j] + vs[j + 1]) / 2;
            let i = 0;
            while (i + 1 < us.length) {
                const st = styleAt((us[i] + us[i + 1]) / 2, vm);
                let k = i + 1;
                while (k + 1 < us.length && styleAt((us[k] + us[k + 1]) / 2, vm) === st) k++;
                this.quad(pt(us[i], vs[j]), pt(us[k], vs[j]), pt(us[k], vs[j + 1]), pt(us[i], vs[j + 1]), out, st, shared);
                i = k;
            }
        }
    }

    /**
     * Axis-aligned box from x0..x1, yTop..yBottom (yTop is the more negative), z0..z1. Faces may be
     * styled individually and carry insets; faces in `skip` are omitted (a face another part butts
     * against). A bottom on the floor (y = 0) is always omitted: it would lie in the carpet's plane.
     */
    box(
        x0: number, x1: number, yTop: number, yBottom: number, z0: number, z1: number,
        style: FaceStyle | BoxStyle,
        opts: { skip?: FaceKey[]; shared?: boolean; insets?: Partial<Record<FaceKey, Inset[]>> } = {},
    ): void {
        const st: BoxStyle = "color" in style ? { top: style, bottom: style, side: style } : style;
        const pick = (k: FaceKey): FaceStyle | undefined => (k === "top" ? st.top ?? st.side : k === "bottom" ? st.bottom ?? st.side : st[k] ?? st.side);
        const skip = new Set(opts.skip ?? []);
        const sh = opts.shared ?? true;
        const [xa, xb] = x0 < x1 ? [x0, x1] : [x1, x0];
        const [za, zb] = z0 < z1 ? [z0, z1] : [z1, z0];
        const [yt, yb] = yTop < yBottom ? [yTop, yBottom] : [yBottom, yTop];
        if (yb === 0) skip.add("bottom");
        this.recordVolume("box", [xa, yt, za], [xb, yb, zb]);
        const face = (k: FaceKey, axis: 0 | 1 | 2, at: number, sign: 1 | -1, u0: number, u1: number, v0: number, v1: number) => {
            const fs = pick(k);
            if (fs && !skip.has(k)) this.panel(axis, at, sign, u0, u1, v0, v1, fs, opts.insets?.[k] ?? [], sh);
        };
        face("top", 1, yt, -1, xa, xb, za, zb);
        face("bottom", 1, yb, 1, xa, xb, za, zb);
        face("px", 0, xb, 1, za, zb, yt, yb);
        face("nx", 0, xa, -1, za, zb, yt, yb);
        face("pz", 2, zb, 1, xa, xb, yt, yb);
        face("nz", 2, za, -1, xa, xb, yt, yb);
    }

    /**
     * A wall-like prism on the WEST edge of the tile: x0..x1 across the thickness, z along the wall up
     * to `zEnd`. With `miter` its -z end follows the diagonal z = x, so the two halves a corner loc draws
     * (the model mirrored, and the model turned a quarter; LocModelLoader / SceneBuilder.addLoc) meet on
     * the diagonal instead of overlapping. End faces are omitted unless `capEnd` (the +z end) is set.
     */
    wallPrism(
        x0: number, x1: number, yTop: number, yBottom: number, zEnd: number, miter: boolean,
        style: { side?: FaceStyle; top?: FaceStyle; px?: FaceStyle; nx?: FaceStyle; end?: FaceStyle },
        opts: { skip?: Array<"top" | "px" | "nx" | "bottom">; capEnd?: boolean; insetsPx?: Inset[] } = {},
    ): void {
        const skip = new Set(opts.skip ?? []);
        if (yBottom === 0) skip.add("bottom");
        const zs = (x: number) => (miter ? x : -64);
        const side = style.side ?? style.top!;
        this.recordVolume(miter ? "mitred" : "prism", [x0, yTop, zs(x0)], [x1, yBottom, zEnd]);
        const top = style.top ?? side;
        if (!skip.has("top")) this.quad([x0, yTop, zs(x0)], [x1, yTop, zs(x1)], [x1, yTop, zEnd], [x0, yTop, zEnd], [0, -1, 0], top);
        if (!skip.has("bottom")) this.quad([x0, yBottom, zs(x0)], [x1, yBottom, zs(x1)], [x1, yBottom, zEnd], [x0, yBottom, zEnd], [0, 1, 0], side);
        if (!skip.has("nx")) this.panel(0, x0, -1, zs(x0), zEnd, yTop, yBottom, style.nx ?? side);
        if (!skip.has("px")) this.panel(0, x1, 1, zs(x1), zEnd, yTop, yBottom, style.px ?? side, opts.insetsPx ?? []);
        if (opts.capEnd) this.quad([x0, yTop, zEnd], [x1, yTop, zEnd], [x1, yBottom, zEnd], [x0, yBottom, zEnd], [0, 0, 1], style.end ?? side);
    }

    /** Box whose top is inset by `bevel` on every side (a chamfered edge; reads as "moulded plastic"). */
    bevelBox(x0: number, x1: number, yTop: number, yBottom: number, z0: number, z1: number, bevel: number, style: FaceStyle | { top?: FaceStyle; side?: FaceStyle; bottom?: FaceStyle }, skipBottom = false): void {
        const st = "color" in style ? { top: style, side: style, bottom: style } : style;
        const side = st.side ?? st.top!;
        const top = st.top ?? side;
        const yShoulder = yTop + bevel;
        // lower straight part
        this.box(x0, x1, yShoulder, yBottom, z0, z1, { side, bottom: st.bottom ?? side }, { skip: skipBottom ? ["top", "bottom"] : ["top"] });
        // top plate
        const tx0 = x0 + bevel, tx1 = x1 - bevel, tz0 = z0 + bevel, tz1 = z1 - bevel;
        this.recordVolume("bevel-top", [Math.min(x0, x1), Math.min(yTop, yShoulder), Math.min(z0, z1)], [Math.max(x0, x1), Math.max(yTop, yShoulder), Math.max(z0, z1)]);
        this.quad([tx0, yTop, tz0], [tx0, yTop, tz1], [tx1, yTop, tz1], [tx1, yTop, tz0], [0, -1, 0], top);
        // four chamfers
        this.quad([x0, yShoulder, z0], [tx0, yTop, tz0], [tx0, yTop, tz1], [x0, yShoulder, z1], [-1, -1, 0], side);
        this.quad([x1, yShoulder, z0], [x1, yShoulder, z1], [tx1, yTop, tz1], [tx1, yTop, tz0], [1, -1, 0], side);
        this.quad([x0, yShoulder, z1], [tx0, yTop, tz1], [tx1, yTop, tz1], [x1, yShoulder, z1], [0, -1, 1], side);
        this.quad([x0, yShoulder, z0], [x1, yShoulder, z0], [tx1, yTop, tz0], [tx0, yTop, tz0], [0, -1, -1], side);
    }

    /** Vertical cylinder (or cone when rTop differs) centred at (cx, cz). */
    cylinder(
        cx: number, cz: number, yTop: number, yBottom: number, rBottom: number, segments: number,
        style: { side: FaceStyle; top?: FaceStyle; bottom?: FaceStyle },
        rTop: number = rBottom,
    ): void {
        const ring = (y: number, r: number): V3[] =>
            Array.from({ length: segments }, (_, i) => {
                const a = (i / segments) * Math.PI * 2;
                return [cx + r * Math.cos(a), y, cz + r * Math.sin(a)];
            });
        const top = ring(yTop, rTop);
        const bot = ring(yBottom, rBottom);
        const rr = Math.max(rTop, rBottom);
        this.recordVolume("cylinder", [cx - rr, Math.min(yTop, yBottom), cz - rr], [cx + rr, Math.max(yTop, yBottom), cz + rr]);
        for (let i = 0; i < segments; i++) {
            const j = (i + 1) % segments;
            const a = ((i + 0.5) / segments) * Math.PI * 2;
            const out: V3 = [Math.cos(a), 0, Math.sin(a)];
            if (rTop > 0) this.quad(bot[i], bot[j], top[j], top[i], out, style.side);
            else this.tri(bot[i], bot[j], [cx, yTop, cz], out, style.side);
        }
        if (style.top && rTop > 0) {
            for (let i = 0; i < segments; i++) this.tri([cx, yTop, cz], top[i], top[(i + 1) % segments], [0, -1, 0], style.top);
        }
        if (style.bottom && yBottom !== 0) {
            for (let i = 0; i < segments; i++) this.tri([cx, yBottom, cz], bot[i], bot[(i + 1) % segments], [0, 1, 0], style.bottom);
        }
    }

    /**
     * A horizontal cylinder inscribed in the box x0..x1, yTop..yBottom, z0..z1 (RS y down): its axis runs along
     * x (axis 0) or z (axis 2); the cross-section is the ellipse inscribed in the other two extents.
     * `skipEnds` drops the end caps that butt another part ("nx"/"px" for an x axis, "nz"/"pz" for a z axis).
     */
    cylinderAxis(
        axis: 0 | 2, x0: number, x1: number, yTop: number, yBottom: number, z0: number, z1: number, segments: number,
        style: { side: FaceStyle; end?: FaceStyle }, skipEnds: Array<"nx" | "px" | "nz" | "pz"> = [],
    ): void {
        const cy = (yTop + yBottom) / 2, ry = (yBottom - yTop) / 2;
        const [c, r, lo, hi] = axis === 0 ? [(z0 + z1) / 2, (z1 - z0) / 2, x0, x1] : [(x0 + x1) / 2, (x1 - x0) / 2, z0, z1];
        const at = (t: number, a: number): V3 => {
            const u = c + r * Math.cos(a), v = cy + ry * Math.sin(a);
            return axis === 0 ? [t, v, u] : [u, v, t];
        };
        this.recordVolume("cylinder", [x0, yTop, z0], [x1, yBottom, z1]);
        for (let i = 0; i < segments; i++) {
            const a0 = (i / segments) * Math.PI * 2, a1 = ((i + 1) / segments) * Math.PI * 2, am = (a0 + a1) / 2;
            const u = Math.cos(am), v = Math.sin(am);
            const out: V3 = axis === 0 ? [0, v, u] : [u, v, 0];
            this.quad(at(lo, a0), at(lo, a1), at(hi, a1), at(hi, a0), out, style.side);
        }
        const end = style.end ?? style.side;
        const lowSkip = axis === 0 ? "nx" : "nz", highSkip = axis === 0 ? "px" : "pz";
        const centre = (t: number): V3 => (axis === 0 ? [t, cy, c] : [c, cy, t]);
        const dir = (s: number): V3 => (axis === 0 ? [s, 0, 0] : [0, 0, s]);
        for (let i = 0; i < segments; i++) {
            const a0 = (i / segments) * Math.PI * 2, a1 = ((i + 1) / segments) * Math.PI * 2;
            if (!skipEnds.includes(lowSkip)) this.tri(centre(lo), at(lo, a0), at(lo, a1), dir(-1), end);
            if (!skipEnds.includes(highSkip)) this.tri(centre(hi), at(hi, a0), at(hi, a1), dir(1), end);
        }
    }

    /**
     * A ramp filling the box, rising toward the `dir` side ("px" | "nx" | "pz" | "nz"): the surface runs from the
     * floor of the box on the opposite side up to its full height on the `dir` side. Faces are named by the
     * world side they face (the slope is "top"); `skip` drops faces that butt another part.
     */
    wedge(
        dir: "px" | "nx" | "pz" | "nz", x0: number, x1: number, yTop: number, yBottom: number, z0: number, z1: number,
        style: { side: FaceStyle; slope?: FaceStyle }, skip: Array<"top" | "bottom" | "px" | "nx" | "pz" | "nz"> = [],
    ): void {
        const alongX = dir === "px" || dir === "nx";
        const sign = dir === "px" || dir === "pz" ? 1 : -1;
        const [a0, a1] = alongX ? [x0, x1] : [z0, z1];
        const [s0, s1] = alongX ? [z0, z1] : [x0, x1];
        const [lowA, highA] = sign > 0 ? [a0, a1] : [a1, a0];
        const P = (a: number, s: number, y: number): V3 => (alongX ? [a, y, s] : [s, y, a]);
        const L0 = P(lowA, s0, yBottom), L1 = P(lowA, s1, yBottom), H0 = P(highA, s0, yBottom), H1 = P(highA, s1, yBottom);
        const T0 = P(highA, s0, yTop), T1 = P(highA, s1, yTop);
        const r: V3 = alongX ? [sign, 0, 0] : [0, 0, sign];
        const l: V3 = alongX ? [0, 0, 1] : [1, 0, 0];
        const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
        const lowSide = alongX ? "nz" : "nx", highSide = alongX ? "pz" : "px";
        const sk = new Set(skip);
        this.recordVolume("wedge", [x0, yTop, z0], [x1, yBottom, z1]);
        if (!sk.has("bottom") && yBottom !== 0) this.quad(L0, L1, H1, H0, [0, 1, 0], style.side);
        if (!sk.has(dir)) this.quad(H0, H1, T1, T0, r, style.side);
        if (!sk.has(lowSide)) this.tri(L0, H0, T0, neg(l), style.side);
        if (!sk.has(highSide)) this.tri(L1, H1, T1, l, style.side);
        if (!sk.has("top")) this.quad(L0, L1, T1, T0, [-r[0], -1, -r[2]], style.slope ?? style.side);
    }

    /**
     * An organic lump (foliage canopy, bush, rock, hay heap): an ellipsoid inscribed in the box, `segments` around,
     * with every vertex pulled in along its radius by up to `lumpy` (0..0.4) of the radius, from a seeded hash
     * (deterministic: same seed, same rock). Alternate rings are turned half a segment so the facets read as
     * irregular triangles, not a lathe. `seated` (the box starts on the floor or on another part): a dome that is
     * widest at its flat base (no bottom face); otherwise it closes underneath. `upper` colours the
     * top half (moss on a rock, sunlit leaves), else `side` everywhere.
     */
    blob(
        x0: number, x1: number, yTop: number, yBottom: number, z0: number, z1: number, segments: number, lumpy: number, seed: number,
        style: { side: FaceStyle; upper?: FaceStyle }, seated: boolean,
    ): void {
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, rx = (x1 - x0) / 2, rz = (z1 - z0) / 2, h = yBottom - yTop;
        const bands = segments >= 8 ? 4 : 3;
        const thetaMax = Math.PI;
        const span = 1 - Math.cos(thetaMax);
        const rnd = (k: number) => hash01(seed, k);
        this.recordVolume("blob", [x0, yTop, z0], [x1, yBottom, z1]);
        const top: V3 = [cx + (rnd(1) - 0.5) * rx * lumpy, yTop, cz + (rnd(2) - 0.5) * rz * lumpy];
        const rings: V3[][] = [];
        for (let k = 1; k <= bands; k++) {
            const th = (k / bands) * thetaMax;
            if (!seated && k === bands) break; // the bottom pole
            // floating: rings on the sphere; seated: rings evenly down the height with the radius growing as
            // sin(k/bands x 90deg)^0.45, a rounded mound with sloping sides
            const y = seated ? yTop + (k / bands) * h : yTop + ((1 - Math.cos(th)) / span) * h;
            const rad = seated ? Math.pow(Math.sin((k / bands) * (Math.PI / 2)), 0.45) : Math.sin(th);
            const ring: V3[] = [];
            for (let i = 0; i < segments; i++) {
                const a = ((i + (k % 2 ? 0 : 0.5)) / segments) * Math.PI * 2;
                const last = seated && k === bands;
                const f = 1 - rnd(100 + k * 37 + i) * lumpy; // pulled in only: the lump stays inside its box
                const dy = last ? 0 : (rnd(900 + k * 41 + i) - 0.5) * h * lumpy * 0.5 / bands;
                ring.push([cx + Math.cos(a) * rx * rad * f, y + dy, cz + Math.sin(a) * rz * rad * f]);
            }
            rings.push(ring);
        }
        const centre: V3 = [cx, yTop + h / 2, cz];
        const out = (p: V3, q: V3, r: V3): V3 => {
            const m: V3 = [(p[0] + q[0] + r[0]) / 3 - centre[0], (p[1] + q[1] + r[1]) / 3 - centre[1], (p[2] + q[2] + r[2]) / 3 - centre[2]];
            return m;
        };
        const st = (k: number) => (style.upper && k < bands / 2 ? style.upper : style.side);
        for (let i = 0; i < segments; i++) {
            const a = rings[0][i], b = rings[0][(i + 1) % segments];
            this.tri(top, a, b, out(top, a, b), style.upper ?? style.side);
        }
        for (let k = 0; k + 1 < rings.length; k++) {
            const A = rings[k], B = rings[k + 1];
            // ring k+1 is turned half a segment against ring k: a strip of triangles
            const shift = (k + 1) % 2 ? 0 : 1;
            for (let i = 0; i < segments; i++) {
                const a0 = A[i], a1 = A[(i + 1) % segments];
                const b0 = B[(i + shift) % segments], b1 = B[(i + shift + segments - 1) % segments];
                const s1 = st(k + 1);
                this.tri(a0, a1, b0, out(a0, a1, b0), s1);
                this.tri(a0, b0, b1, out(a0, b0, b1), s1);
            }
        }
        if (!seated) {
            const last = rings[rings.length - 1];
            const bottom: V3 = [cx + (rnd(3) - 0.5) * rx * lumpy, yBottom, cz + (rnd(4) - 0.5) * rz * lumpy];
            for (let i = 0; i < segments; i++) {
                const a = last[i], b = last[(i + 1) % segments];
                this.tri(bottom, a, b, out(bottom, a, b), style.side);
            }
        }
    }

    append(m: Mesh, dx = 0, dy = 0, dz = 0): void {
        const map = m.vertices.map((v) => this.vertex([v[0] + dx, v[1] + dy, v[2] + dz], false));
        for (const f of m.faces) this.faces.push({ ...f, a: map[f.a], b: map[f.b], c: map[f.c] });
    }

    build(priority?: number): Mesh {
        const mesh: Mesh = { vertices: this.vertices.slice(), faces: this.faces.slice() };
        if (priority !== undefined) mesh.priority = priority;
        return mesh;
    }
}

/** A deterministic hash of (seed, k) to [0, 1): the source of every "random" shape in the DSL (builds are reproducible). */
export function hash01(seed: number, k: number): number {
    let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(k | 0, 0x85ebca6b)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 4294967296;
}

export function translate(m: Mesh, dx: number, dy: number, dz: number): Mesh {
    return { ...m, vertices: m.vertices.map((v) => [v[0] + dx, v[1] + dy, v[2] + dz] as V3) };
}

export function triangles(m: Mesh): number {
    return m.faces.length;
}
