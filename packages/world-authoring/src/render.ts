// Server-side renders of a Mesh (spec §5 "Server-side render", §6.4 step 7; the kit contact sheets; the OSRS style
// analysis, docs/research/osrs-style-analysis.md): a zero-dependency software rasteriser (orthographic, z-buffer,
// alpha blended last) that lights a model EXACTLY as the client lights a loc, so a render here is what the game
// and the editor's three.js stage (apps/studio/src/render/light.ts) show:
//   - normals as ModelData.calculateVertexNormals: each face normal scaled to length 256 and summed into its
//     three vertices for Gouraud faces (render type 0, vertices shared by position); render type 1 faces keep
//     their own normal (flat);
//   - ModelData.light with ambient 64 + loc ambient, contrast 768 + loc contrast and the scene light
//     (-50, -10, -50) (LocModelLoader.getModel, SceneBuilder), each face corner's light blended into the
//     face's HSL lightness (ColorUtil.blendLight);
//   - HSL → RGB through the client's HSL_RGB_MAP (ColorUtil.buildPalette at brightness 0.8), then the three
//     corner colours interpolated across the face in RGB, as the WebGL renderer's vertex colours are.
// (runecopy-mvd apps/client/rs, read only.) The light is fixed in the world: views move the camera, not the model.
// Four views: the front three-quarter from the south-west, the front, the side from the east, and the back
// three-quarter from the north-east.

import { hslToRgb, type Mesh } from "./model.ts";
import { encodePng } from "./png.ts";

type V3 = [number, number, number];

// ------------------------------------------------------------------ the client's model lighting

/** the scene light SceneBuilder passes to every loc (x, y, z; y down) */
export const LIGHT: V3 = [-50, -10, -50];

/** ColorUtil.blendLight */
export function blendLight(hsl: number, lightness: number): number {
    let l = ((hsl & 127) * lightness) >> 7;
    if (l < 2) l = 2;
    else if (l > 126) l = 126;
    return (hsl & 0xff80) + l;
}

/**
 * The lit packed-HSL colour of every face corner (length faces x 3) as ModelData.light computes it, with the
 * loc's own ambient and contrast (the values a loc def carries; 64 and 768 are added here).
 */
export function litHsl(mesh: Mesh, ambient = 0, contrast = 0, light: V3 = LIGHT): Int32Array {
    const vn = new Float64Array(mesh.vertices.length * 3);
    const mag = new Int32Array(mesh.vertices.length);
    const fn = new Float64Array(mesh.faces.length * 3);
    mesh.faces.forEach((f, i) => {
        const A = mesh.vertices[f.a], B = mesh.vertices[f.b], C = mesh.vertices[f.c];
        const dx0 = B[0] - A[0], dy0 = B[1] - A[1], dz0 = B[2] - A[2];
        const dx1 = C[0] - A[0], dy1 = C[1] - A[1], dz1 = C[2] - A[2];
        let nx = dy0 * dz1 - dy1 * dz0, ny = dz0 * dx1 - dz1 * dx0, nz = dx0 * dy1 - dx1 * dy0;
        while (nx > 8192 || ny > 8192 || nz > 8192 || nx < -8192 || ny < -8192 || nz < -8192) {
            nx >>= 1;
            ny >>= 1;
            nz >>= 1;
        }
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz) | 0 || 1;
        nx = ((nx * 256) / len) | 0;
        ny = ((ny * 256) / len) | 0;
        nz = ((nz * 256) / len) | 0;
        fn[i * 3] = nx;
        fn[i * 3 + 1] = ny;
        fn[i * 3 + 2] = nz;
        if (f.renderType === 1) return;
        for (const v of [f.a, f.b, f.c]) {
            vn[v * 3] += nx;
            vn[v * 3 + 1] += ny;
            vn[v * 3 + 2] += nz;
            mag[v]++;
        }
    });
    const amb = ambient + 64, con = contrast + 768;
    const [lx, ly, lz] = light;
    const intensity = ((Math.sqrt(lx * lx + ly * ly + lz * lz) | 0) * con) >> 8;
    const out = new Int32Array(mesh.faces.length * 3);
    mesh.faces.forEach((f, i) => {
        if (f.renderType === 1) {
            const d = lx * fn[i * 3] + ly * fn[i * 3 + 1] + lz * fn[i * 3 + 2];
            out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = blendLight(f.color, (amb + d / ((intensity >> 1) + intensity)) | 0);
            return;
        }
        const corners = [f.a, f.b, f.c];
        for (let k = 0; k < 3; k++) {
            const v = corners[k];
            const d = lx * vn[v * 3] + ly * vn[v * 3 + 1] + lz * vn[v * 3 + 2];
            out[i * 3 + k] = blendLight(f.color, (amb + d / (intensity * (mag[v] || 1))) | 0);
        }
    });
    return out;
}

// ------------------------------------------------------------------ views and the rasteriser

export type View = { name: string; yaw: number; pitch: number };
export const VIEWS: View[] = [
    { name: "front-left", yaw: Math.PI / 4, pitch: Math.PI / 6 },
    { name: "front", yaw: 0, pitch: Math.PI / 9 },
    { name: "side", yaw: -Math.PI / 2, pitch: Math.PI / 9 },
    { name: "back-right", yaw: Math.PI + Math.PI / 4, pitch: Math.PI / 6 },
];

export const BACKGROUND = 0x1c1f28;
const GROUND = 0x66686c;

function transform(v: V3, yaw: number, pitch: number): V3 {
    const x1 = v[0] * Math.cos(yaw) + v[2] * Math.sin(yaw);
    const z1 = -v[0] * Math.sin(yaw) + v[2] * Math.cos(yaw);
    const y2 = v[1] * Math.cos(pitch) - z1 * Math.sin(pitch);
    const z2 = v[1] * Math.sin(pitch) + z1 * Math.cos(pitch);
    return [x1, y2, z2];
}

export type RenderOpts = {
    size?: number;
    footprint?: { w: number; h: number };
    /** the loc's ambient and contrast (LibraryObject.ambient / .contrast; a stock loc def's opcodes 29 / 39) */
    ambient?: number;
    contrast?: number;
    /** fixed scale (pixels per unit) instead of fitting the view; for side-by-side comparisons at one scale */
    pixelsPerUnit?: number;
    /** the view centre in RS units (default: the centre of the fitted bounds) */
    centre?: V3;
    /** the ground tile colour (0xRRGGBB) and the background */
    ground?: number;
    background?: number;
    /**
     * per face: a textured face's mean texel colour (0xRRGGBB, already through the brightness curve) or -1. The
     * client draws a textured face as texel x (lit lightness / 127) (main.frag.glsl); research renders of stock
     * models use it, our models have no textures.
     */
    textureRgb?: ArrayLike<number>;
    /**
     * the lit packed HSL of every face corner (faces x 3), computed beforehand: a posed character keeps the colours
     * of its rest pose, as the client lights a player once before animating it
     */
    lit?: Int32Array;
};

/** RGB pixels (size x size x 3) of one view. */
export function renderView(mesh: Mesh, view: View, opts: RenderOpts = {}): Uint8Array {
    const size = opts.size ?? 256;
    const fw = (opts.footprint?.w ?? 1) * 64, fh = (opts.footprint?.h ?? 1) * 64;
    const floor: V3[] = [[-fw, 0, -fh], [fw, 0, -fh], [fw, 0, fh], [-fw, 0, fh]];
    const tex = opts.textureRgb;
    const lit = opts.lit ?? litHsl(tex ? { ...mesh, faces: mesh.faces.map((f, i) => (tex[i] >= 0 ? { ...f, color: (f.color & 0xff80) | 127 } : f)) } : mesh, opts.ambient ?? 0, opts.contrast ?? 0);
    const texel = (rgb: number, l: number) => {
        const k = (l & 127) / 127;
        return (Math.min(255, Math.round(((rgb >> 16) & 255) * k)) << 16) | (Math.min(255, Math.round(((rgb >> 8) & 255) * k)) << 8) | Math.min(255, Math.round((rgb & 255) * k));
    };
    type Tri = { p: [V3, V3, V3]; rgb: [number, number, number]; opacity: number };
    const tris: Tri[] = mesh.faces.map((f, i) => ({
        p: [mesh.vertices[f.a] as V3, mesh.vertices[f.b] as V3, mesh.vertices[f.c] as V3],
        rgb: (tex && tex[i] >= 0 ? [0, 1, 2].map((k) => texel(tex[i], lit[i * 3 + k])) : [0, 1, 2].map((k) => hslToRgb(lit[i * 3 + k]))) as [number, number, number],
        opacity: 1 - (f.alpha ?? 0) / 255,
    }));
    const all: V3[] = [...floor, ...mesh.vertices.map((v) => v as V3)].map((v) => transform(v, view.yaw, view.pitch));
    const xs = all.map((v) => v[0]), ys = all.map((v) => v[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const scale = opts.pixelsPerUnit ?? (size * 0.86) / Math.max(x1 - x0, y1 - y0, 1);
    const c = opts.centre ? transform(opts.centre, view.yaw, view.pitch) : [(x0 + x1) / 2, (y0 + y1) / 2, 0];
    const ox = size / 2 - c[0] * scale, oy = size / 2 - c[1] * scale;
    const bg = opts.background ?? BACKGROUND;
    const px = new Uint8Array(size * size * 3);
    for (let i = 0; i < size * size; i++) {
        px[i * 3] = (bg >> 16) & 255;
        px[i * 3 + 1] = (bg >> 8) & 255;
        px[i * 3 + 2] = bg & 255;
    }
    const depth = new Float32Array(size * size).fill(Infinity);
    const raster = (t: Tri, write: boolean) => {
        const q = t.p.map((v) => transform(v, view.yaw, view.pitch)).map((v) => [v[0] * scale + ox, v[1] * scale + oy, v[2]] as V3);
        const area = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1]);
        // a face is visible when its outward normal points at the viewer (-z after the transform): a negative
        // signed area on screen (y down) for the RS outward winding (the client culls back faces)
        if (area >= 0) return;
        const minX = Math.max(0, Math.floor(Math.min(q[0][0], q[1][0], q[2][0])));
        const maxX = Math.min(size - 1, Math.ceil(Math.max(q[0][0], q[1][0], q[2][0])));
        const minY = Math.max(0, Math.floor(Math.min(q[0][1], q[1][1], q[2][1])));
        const maxY = Math.min(size - 1, Math.ceil(Math.max(q[0][1], q[1][1], q[2][1])));
        const ch = (k: number, s: number) => (t.rgb[k] >> s) & 255;
        const R = [ch(0, 16), ch(1, 16), ch(2, 16)], G = [ch(0, 8), ch(1, 8), ch(2, 8)], B = [ch(0, 0), ch(1, 0), ch(2, 0)];
        for (let y = minY; y <= maxY; y++) {
            for (let x = minX; x <= maxX; x++) {
                const sx = x + 0.5, sy = y + 0.5;
                const w0 = ((q[1][0] - sx) * (q[2][1] - sy) - (q[2][0] - sx) * (q[1][1] - sy)) / area;
                const w1 = ((q[2][0] - sx) * (q[0][1] - sy) - (q[0][0] - sx) * (q[2][1] - sy)) / area;
                const w2 = 1 - w0 - w1;
                if (w0 < 0 || w1 < 0 || w2 < 0) continue;
                const z = w0 * q[0][2] + w1 * q[1][2] + w2 * q[2][2];
                const i = y * size + x;
                if (z >= depth[i] - 0.01) continue;
                if (write) depth[i] = z;
                const o = t.opacity;
                px[i * 3] = Math.round(px[i * 3] * (1 - o) + (w0 * R[0] + w1 * R[1] + w2 * R[2]) * o);
                px[i * 3 + 1] = Math.round(px[i * 3 + 1] * (1 - o) + (w0 * G[0] + w1 * G[1] + w2 * G[2]) * o);
                px[i * 3 + 2] = Math.round(px[i * 3 + 2] * (1 - o) + (w0 * B[0] + w1 * B[1] + w2 * B[2]) * o);
            }
        }
    };
    // the ground tile under the footprint, a hair below the floor plane, both windings
    const g = opts.ground ?? GROUND;
    const gr = (p: [V3, V3, V3]): Tri => ({ p, rgb: [g, g, g], opacity: 1 });
    const fl = floor.map((v) => [v[0], v[1] + 0.5, v[2]] as V3);
    for (const t of [gr([fl[0], fl[2], fl[1]]), gr([fl[0], fl[3], fl[2]]), gr([fl[0], fl[1], fl[2]]), gr([fl[0], fl[2], fl[3]])]) raster(t, true);
    for (const t of tris) if (t.opacity >= 1) raster(t, true);
    for (const t of tris) if (t.opacity < 1) raster(t, false);
    return px;
}

/** Tiles of size x size RGB cells into one sheet (row-major, `cols` per row). */
export function sheet(cells: Uint8Array[], size: number, cols: number, background = 0x1c1c1c): { rgb: Uint8Array; w: number; h: number } {
    const rows = Math.ceil(cells.length / cols);
    const w = cols * size, h = rows * size;
    const rgb = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]] = [(background >> 16) & 255, (background >> 8) & 255, background & 255];
    cells.forEach((c, i) => {
        const [cx, cy] = [(i % cols) * size, Math.floor(i / cols) * size];
        for (let y = 0; y < size; y++) rgb.set(c.subarray(y * size * 3, (y + 1) * size * 3), ((cy + y) * w + cx) * 3);
    });
    return { rgb, w, h };
}

/** The four review views as PNGs. */
export function renderViews(mesh: Mesh, opts: RenderOpts = {}): Buffer[] {
    const size = opts.size ?? 256;
    return VIEWS.map((v) => encodePng(renderView(mesh, v, { ...opts, size }), size, size));
}
