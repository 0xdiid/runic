// A headless preview of a built room, no browser: builds the room's bundle, decodes its terrain.bin and
// locs.bin back through the ported decoders (so the picture is of the encoded bytes, not the room file),
// and rasterises them in software: the terrain with its heights, overlay colours and the underlay blend
// (an approximation of SceneBuilder.blendUnderlays), and every loc's library model placed where the client
// draws it (overlap.ts placementTransforms: rotation, the corner wall's two copies, wall-decoration
// displacement), raised to its tile's height. A z-buffer, alpha blended in order.
// Colours go through the client's HSL palette (model.ts hslToRgb). Locs are lit exactly as the client lights them
// (render.ts litHsl: Gouraud, the loc's ambient and contrast, the scene light); the terrain's light and blend are approximations.
//
//   node --disable-warning=ExperimentalWarning scripts/room-preview.ts <slug> [--rooms-dir d] [--out dir] [--size px] [--margin tiles] [--fog]
// An exterior room (ADR 0016) is drawn with its vista: the 3 x 3 block of squares, the eight round its own
// made by vista-build.ts vistaSquare (as the bundle makes its own square) and decoded through the same encoders, `--margin` tiles
// of it round the room (default 3; 24 is a good look), and with `--fog` faded to the sky colour toward the
// margin the way the client's fog fades to its draw distance.
// Writes <out>/<slug>-view.png (a three-quarter view from the south-west) and <out>/<slug>-plan.png (from
// above). Default out: build/previews.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { floorTypes } from "../src/floors.ts";
import { buildBundle, FIRST_LOC_ID, floorIds } from "../src/bundle.ts";
import { libraryWith } from "../src/extra.ts";
import { loadGameLibrary } from "../src/objects/game.ts";
import { gameDir } from "../../../tools/game.mjs";
import { Shape } from "../src/loc.ts";
import { decodeLocs, decodeTerrain, encodeLocs, encodeTerrain, tileKey, type LocPlacement, type Tile } from "../src/mapfile.ts";
import { FIRST_VISTA_LOC_ID, vistaSquare } from "../src/vista-build.ts";
import { placementTransforms, type Vec } from "../src/overlap.ts";
import { loadRoom, REPO_ROOT, roomEnvironment } from "../src/room.ts";
import { litHsl } from "../src/render.ts";
import { hslToRgb } from "../src/model.ts";
import { encodePng } from "../src/png.ts";

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const slug = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
if (!slug) {
    console.error("usage: room-preview.ts <slug> [--rooms-dir d] [--out dir] [--size px]");
    process.exit(2);
}
const roomsDirOpt = opt("rooms-dir") ?? (process.env.RUNIC_GAME ? path.join(gameDir(REPO_ROOT), "rooms") : undefined);
if (!roomsDirOpt) {
    console.error("--rooms-dir <dir> or RUNIC_GAME=<game dir> is required");
    process.exit(2);
}
const roomsDir = path.resolve(roomsDirOpt);
const outDir = path.resolve(opt("out", path.join(REPO_ROOT, "build/previews")));
const size = Number(opt("size", "1024"));

// ------------------------------------------------------------------ colour

const rgbOf = (n: number): Vec => [(n >> 16) & 255, (n >> 8) & 255, n & 255];

// ------------------------------------------------------------------ the scene

const room = loadRoom(roomsDir, slug);
await loadGameLibrary(path.dirname(roomsDir));
const lib = libraryWith();
const bundle = buildBundle(room, lib);
const region = room.region!;
// block coordinates: the room's square at 64..127 (an indoor room's preview never leaves it)
const terrain = new Map<string, Tile>();
const locs: LocPlacement[] = [];
const addSquare = (sdx: number, sdy: number, t: Uint8Array, l: Uint8Array) => {
    for (const [k, v] of decodeTerrain(t)) {
        const [lv, x, y] = k.split(",").map(Number);
        terrain.set(tileKey(lv, x + (sdx + 1) * 64, y + (sdy + 1) * 64), v);
    }
    for (const loc of decodeLocs(l)) locs.push({ ...loc, x: loc.x + (sdx + 1) * 64, y: loc.y + (sdy + 1) * 64 });
};
addSquare(0, 0, bundle.terrain, bundle.locs);
if (room.vista) for (const sdx of [-1, 0, 1]) for (const sdy of [-1, 0, 1]) if (sdx || sdy) {
    const sq = vistaSquare(room, lib, sdx, sdy, region.level);
    addSquare(sdx, sdy, encodeTerrain(sq.tiles), encodeLocs(sq.locs));
}
const objectOf = (id: number) => (id >= FIRST_VISTA_LOC_ID ? lib.objects[id - FIRST_VISTA_LOC_ID] : lib.objects[id - FIRST_LOC_ID]);
const ids = floorIds();
const byOverlay = new Map<number, number>();
const byUnderlay = new Map<number, number>();
for (const [k, f] of Object.entries(floorTypes())) (f.kind === "overlay" ? byOverlay : byUnderlay).set(ids[k], f.rgb);

const MARGIN = Number(opt("margin", "3"));
const FOG = args.includes("--fog");
const lo = room.vista ? 1 : 65, hi = room.vista ? 190 : 126;
const rx0 = 64 + region.originX, ry0 = 64 + region.originY;
const x0 = Math.max(lo, rx0 - MARGIN), x1 = Math.min(hi, rx0 + room.size.w + MARGIN);
const y0 = Math.max(lo, ry0 - MARGIN), y1 = Math.min(hi, ry0 + room.size.h + MARGIN);
/** fog toward the sky: 0 inside the room, 1 at the margin (Chebyshev distance, as the client's fog box) */
const fogAt = (wx: number, wz: number): number => {
    if (!FOG) return 0;
    const tx = wx / 128, ty = wz / 128;
    const d = Math.max(rx0 - tx, tx - (rx0 + room.size.w), ry0 - ty, ty - (ry0 + room.size.h), 0);
    return Math.min(1, Math.max(0, (d - MARGIN * 0.35) / (MARGIN * 0.65)));
};
const tileAt = (x: number, y: number) => terrain.get(tileKey(region.level, x, y)) ?? {};
/** corner height (RS y, negative is up) of the tile's south-west corner */
const cornerY = (x: number, y: number) => -(tileAt(x, y).height ?? 0) * 8;
const groundY = (wx: number, wz: number) => {
    const tx = Math.floor(wx / 128), ty = Math.floor(wz / 128);
    const fx = wx / 128 - tx, fy = wz / 128 - ty;
    const a = cornerY(tx, ty), b = cornerY(tx + 1, ty), c = cornerY(tx, ty + 1), d = cornerY(tx + 1, ty + 1);
    return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
};
/** the underlay blend of a tile: the average underlay colour over the client's 10 x 10 window (x-4..x+5, y-4..y+5) */
const blendCache = new Map<string, Vec | null>();
function blendAt(x: number, y: number): Vec | null {
    const k = `${x},${y}`;
    if (blendCache.has(k)) return blendCache.get(k)!;
    let r = 0, g = 0, b = 0, n = 0;
    for (let dx = -4; dx <= 5; dx++) for (let dy = -4; dy <= 5; dy++) {
        const u = tileAt(x + dx, y + dy).underlay;
        const rgb = u !== undefined ? byUnderlay.get(u) : undefined;
        if (rgb === undefined) continue;
        const [cr, cg, cb] = rgbOf(rgb);
        r += cr; g += cg; b += cb; n++;
    }
    const v: Vec | null = n ? [r / n, g / n, b / n] : null;
    blendCache.set(k, v);
    return v;
}

type Tri = { p: [Vec, Vec, Vec]; c: [Vec, Vec, Vec]; opacity: number; cull: boolean };
const tris: Tri[] = [];
const toLight = (() => {
    const v: Vec = [-0.5, -1, -0.6];
    const l = Math.hypot(...v);
    return v.map((x) => x / l) as Vec;
})();
const shadeOf = (a: Vec, b: Vec, c: Vec, ambient: number): number => {
    const u: Vec = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v: Vec = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: Vec = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    const lam = Math.abs((n[0] * toLight[0] + n[1] * toLight[1] + n[2] * toLight[2]) / l);
    return ambient + (1 - ambient) * lam;
};
const scale3 = (c: Vec, k: number): Vec => [c[0] * k, c[1] * k, c[2] * k];

// terrain: two triangles per tile, corner colours from the blend, overlays flat
for (let x = x0; x < x1; x++) {
    for (let y = y0; y < y1; y++) {
        const t = tileAt(x, y);
        const P = (cx: number, cy: number): Vec => [cx * 128, cornerY(cx, cy), cy * 128];
        const sw = P(x, y), se = P(x + 1, y), ne = P(x + 1, y + 1), nw = P(x, y + 1);
        let cols: [Vec, Vec, Vec, Vec];
        if (t.overlay !== undefined && byOverlay.has(t.overlay)) {
            const c = rgbOf(byOverlay.get(t.overlay)!);
            cols = [c, c, c, c];
        } else {
            const b = [blendAt(x, y), blendAt(x + 1, y), blendAt(x + 1, y + 1), blendAt(x, y + 1)];
            const fallback: Vec = [28, 31, 40];
            cols = b.map((v) => v ?? fallback) as [Vec, Vec, Vec, Vec];
        }
        const s1 = shadeOf(sw, se, ne, 0.55), s2 = shadeOf(sw, ne, nw, 0.55);
        tris.push({ p: [sw, se, ne], c: [scale3(cols[0], s1), scale3(cols[1], s1), scale3(cols[2], s1)], opacity: 1, cull: false });
        tris.push({ p: [sw, ne, nw], c: [scale3(cols[0], s2), scale3(cols[2], s2), scale3(cols[3], s2)], opacity: 1, cull: false });
    }
}

// locs: the library model where the client draws it, on the ground
const wallDecor = new Map<string, number>();
for (const l of locs) if (l.shape === Shape.WALL || l.shape === Shape.WALL_CORNER) wallDecor.set(`${l.x},${l.y}`, objectOf(l.id)?.decorDisplacement ?? 16);
for (const l of locs) {
    if (l.x < x0 - 2 || l.x > x1 + 1 || l.y < y0 - 2 || l.y > y1 + 1) continue;
    const o = objectOf(l.id);
    if (!o) throw new Error(`loc ${l.id} is not in the library`);
    const mesh = l.shape === Shape.WALL_CORNER && o.cornerMesh ? o.cornerMesh : o.mesh;
    const pl = { key: o.key, mesh, x: l.x, y: l.y, shape: l.shape, rotation: l.rotation, sizeX: o.sizeX ?? 1, sizeY: o.sizeY ?? 1 };
    let sx = pl.sizeX, sy = pl.sizeY;
    if (l.rotation & 1) [sx, sy] = [sy, sx];
    const lift = groundY(l.x * 128 + sx * 64, l.y * 128 + sy * 64);
    for (const t of placementTransforms(pl, (x, y) => wallDecor.get(`${x},${y}`) ?? 16)) {
        // the model as the client places it (rotated, mirrored), then lit as the client lights a loc: Gouraud
        // normals, ambient 64 + loc, contrast 768 + loc, the light (-50, -10, -50) fixed in the world
        const placed = {
            vertices: mesh.vertices.map((q) => t.xf(q as Vec)),
            faces: mesh.faces.map((f) => (t.flip ? { ...f, b: f.c, c: f.b } : f)),
        };
        const lit = litHsl(placed, o.ambient ?? 0, o.contrast ?? 0);
        placed.faces.forEach((f, i) => {
            const p = [placed.vertices[f.a], placed.vertices[f.b], placed.vertices[f.c]].map((w) => [w[0], w[1] + lift, w[2]] as Vec) as [Vec, Vec, Vec];
            const c = [0, 1, 2].map((k) => rgbOf(hslToRgb(lit[i * 3 + k]))) as [Vec, Vec, Vec];
            tris.push({ p, c, opacity: 1 - (f.alpha ?? 0) / 255, cull: true });
        });
    }
}

// fog: every vertex toward the sky colour by its distance from the room
const skyRgb = parseInt(roomEnvironment(room).sky.slice(1), 16);
if (FOG) {
    const sk = rgbOf(skyRgb);
    for (const t of tris) t.c = t.c.map((c, i) => {
        const f = fogAt(t.p[i][0], t.p[i][2]);
        return [c[0] + (sk[0] - c[0]) * f, c[1] + (sk[1] - c[1]) * f, c[2] + (sk[2] - c[2]) * f] as Vec;
    }) as [Vec, Vec, Vec];
}

// ------------------------------------------------------------------ raster

function render(yaw: number, pitch: number, w: number, h: number, background: number): Uint8Array {
    const xf = (v: Vec): Vec => {
        // world: x east, y down, z north. Camera yaw about the vertical, then pitch; screen y down.
        const x1 = v[0] * Math.cos(yaw) - v[2] * Math.sin(yaw);
        const z1 = v[0] * Math.sin(yaw) + v[2] * Math.cos(yaw);
        const sy = v[1] * Math.cos(pitch) - z1 * Math.sin(pitch);
        const depth = v[1] * Math.sin(pitch) + z1 * Math.cos(pitch); // smaller is nearer (the camera is to the south, above)
        return [x1, sy, depth];
    };
    const all = tris.flatMap((t) => t.p.map(xf));
    const xs = all.map((v) => v[0]), ys = all.map((v) => v[1]);
    let ax = Infinity, bx = -Infinity, ay = Infinity, by = -Infinity;
    for (const v of xs) (ax = Math.min(ax, v)), (bx = Math.max(bx, v));
    for (const v of ys) (ay = Math.min(ay, v)), (by = Math.max(by, v));
    const k = Math.min((w * 0.96) / (bx - ax), (h * 0.96) / (by - ay));
    const ox = w / 2 - ((ax + bx) / 2) * k, oy = h / 2 - ((ay + by) / 2) * k;
    const px = new Uint8Array(w * h * 3);
    const [br, bg, bb] = rgbOf(background);
    for (let i = 0; i < w * h; i++) [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]] = [br, bg, bb];
    const depth = new Float32Array(w * h).fill(Infinity);
    const draw = (t: Tri) => {
        const q = t.p.map(xf).map((v) => [v[0] * k + ox, v[1] * k + oy, v[2]] as Vec);
        const area = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1]);
        if (Math.abs(area) < 1e-9) return;
        if (t.cull && area >= 0) return; // the RS outward winding faces the viewer with a negative area
        const minX = Math.max(0, Math.floor(Math.min(q[0][0], q[1][0], q[2][0]))), maxX = Math.min(w - 1, Math.ceil(Math.max(q[0][0], q[1][0], q[2][0])));
        const minY = Math.max(0, Math.floor(Math.min(q[0][1], q[1][1], q[2][1]))), maxY = Math.min(h - 1, Math.ceil(Math.max(q[0][1], q[1][1], q[2][1])));
        for (let y = minY; y <= maxY; y++) {
            for (let x = minX; x <= maxX; x++) {
                const sx = x + 0.5, sy = y + 0.5;
                const w0 = ((q[1][0] - sx) * (q[2][1] - sy) - (q[2][0] - sx) * (q[1][1] - sy)) / area;
                const w1 = ((q[2][0] - sx) * (q[0][1] - sy) - (q[0][0] - sx) * (q[2][1] - sy)) / area;
                const w2 = 1 - w0 - w1;
                if (w0 < 0 || w1 < 0 || w2 < 0) continue;
                const z = w0 * q[0][2] + w1 * q[1][2] + w2 * q[2][2];
                const i = y * w + x;
                if (z >= depth[i] - 0.05) continue;
                if (t.opacity >= 1) depth[i] = z;
                for (let ch = 0; ch < 3; ch++) {
                    const c = Math.min(255, w0 * t.c[0][ch] + w1 * t.c[1][ch] + w2 * t.c[2][ch]);
                    px[i * 3 + ch] = Math.round(px[i * 3 + ch] * (1 - t.opacity) + c * t.opacity);
                }
            }
        }
    };
    for (const t of tris) if (t.opacity >= 1) draw(t);
    for (const t of tris) if (t.opacity < 1) draw(t);
    return px;
}

const sky = skyRgb;
mkdirSync(outDir, { recursive: true });
const viewW = size, viewH = Math.round(size * 0.75);
const view = path.join(outDir, `${slug}-view.png`);
writeFileSync(view, encodePng(render(Math.PI / 6, Math.PI / 5, viewW, viewH, sky), viewW, viewH));
const plan = path.join(outDir, `${slug}-plan.png`);
writeFileSync(plan, encodePng(render(0, Math.PI / 2 - 0.0001, size, size, sky), size, size));
console.error(`[room-preview] ${slug}@${bundle.hash.slice(0, 12)}: ${locs.length} locs, ${tris.length} triangles -> ${view}, ${plan}`);
