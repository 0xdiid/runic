// The source `Mesh` (world-authoring model.ts) lit the way the client lights a loc, without three.js
// so it can be unit-tested: vertex normals as ModelData.calculateVertexNormals (Gouraud faces share them,
// renderType 1 faces use their own), then ModelData.light with the loc's ambient + 64 and contrast + 768
// and the scene light (-50, -10, -50) (LocModelLoader; runecopy-mvd f9d37bd0, read only), each face
// vertex's lightness blended into the face's HSL (ColorUtil.blendLight) and looked up in HSL_RGB_MAP.
// Rotation and the corner mirror are applied to the vertices first, as the client does before lighting,
// so the light stays fixed in the world. Space: RS model units, x east, y down, z north.

import { hslToRgb } from "./palette.ts";

export type V3 = [number, number, number];
/** renderType 2 is hidden (a character's joint marker); objects never use it */
export type MeshFace = { a: number; b: number; c: number; color: number; renderType?: 0 | 1 | 2; priority?: number; alpha?: number };
export type MeshJson = { vertices: V3[]; faces: MeshFace[]; priority?: number };

export const LIGHT: V3 = [-50, -10, -50];

/** Rotate about the vertical axis by `a` radians in the client's sense (a = π/2 is ModelData.rotate90: x' = z, z' = -x). */
export function rsRotate(v: V3, a: number): V3 {
    const c = Math.cos(a), s = Math.sin(a);
    return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
}

/** Exact quarter turns (rotation 0..3) and the WALL_CORNER mirror (z → -z, winding flipped). */
export function transform(mesh: MeshJson, rot: number, mirror = false): MeshJson {
    const r = ((rot % 4) + 4) % 4;
    const vertices = mesh.vertices.map(([x, y, z0]): V3 => {
        const z = mirror ? -z0 : z0;
        if (r === 1) return [z, y, -x];
        if (r === 2) return [-x, y, -z];
        if (r === 3) return [-z, y, x];
        return [x, y, z];
    });
    const faces = mirror ? mesh.faces.map((f) => ({ ...f, a: f.c, c: f.a })) : mesh.faces;
    return { vertices, faces, priority: mesh.priority };
}

export type Normals = { vertex: Float64Array; mag: Int32Array; face: Float64Array };

/** ModelData.calculateVertexNormals: each face normal scaled to length 256, summed into its Gouraud vertices. */
export function normals(mesh: MeshJson): Normals {
    const vertex = new Float64Array(mesh.vertices.length * 3);
    const mag = new Int32Array(mesh.vertices.length);
    const face = new Float64Array(mesh.faces.length * 3);
    mesh.faces.forEach((f, i) => {
        const A = mesh.vertices[f.a], B = mesh.vertices[f.b], C = mesh.vertices[f.c];
        const dx0 = B[0] - A[0], dy0 = B[1] - A[1], dz0 = B[2] - A[2];
        const dx1 = C[0] - A[0], dy1 = C[1] - A[1], dz1 = C[2] - A[2];
        let nx = dy0 * dz1 - dy1 * dz0, ny = dz0 * dx1 - dz1 * dx0, nz = dx0 * dy1 - dx1 * dy0;
        // the client halves a long normal until every component fits in ±8192, then takes an integer length
        while (nx > 8192 || ny > 8192 || nz > 8192 || nx < -8192 || ny < -8192 || nz < -8192) {
            nx >>= 1;
            ny >>= 1;
            nz >>= 1;
        }
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz) | 0 || 1;
        nx = Math.trunc((nx * 256) / len);
        ny = Math.trunc((ny * 256) / len);
        nz = Math.trunc((nz * 256) / len);
        face[i * 3] = nx;
        face[i * 3 + 1] = ny;
        face[i * 3 + 2] = nz;
        if (f.renderType === 1) return;
        for (const v of [f.a, f.b, f.c]) {
            vertex[v * 3] += nx;
            vertex[v * 3 + 1] += ny;
            vertex[v * 3 + 2] += nz;
            mag[v]++;
        }
    });
    return { vertex, mag, face };
}

/** ColorUtil.blendLight. */
export function blendLight(hsl: number, lightness: number): number {
    let l = ((hsl & 127) * lightness) >> 7;
    if (l < 2) l = 2;
    else if (l > 126) l = 126;
    return (hsl & 0xff80) + l;
}

/**
 * The lit colour of every face corner: 0xRRGGBB per (face, corner), length faces × 3. `light` is the scene
 * light in the mesh's own frame (rotate it with rsRotate(LIGHT, -yaw) to spin a model under a fixed light).
 */
export function litColours(mesh: MeshJson, n: Normals, ambient: number, contrast: number, light: V3 = LIGHT): Int32Array {
    const amb = ambient + 64, con = contrast + 768;
    const [lx, ly, lz] = light;
    const intensity = (Math.trunc(Math.sqrt(lx * lx + ly * ly + lz * lz)) * con) >> 8;
    const out = new Int32Array(mesh.faces.length * 3);
    mesh.faces.forEach((f, i) => {
        if (f.renderType === 1) {
            const d = lx * n.face[i * 3] + ly * n.face[i * 3 + 1] + lz * n.face[i * 3 + 2];
            const rgb = hslToRgb(blendLight(f.color, Math.trunc(amb + d / ((intensity >> 1) + intensity))));
            out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = rgb;
            return;
        }
        const corners = [f.a, f.b, f.c];
        for (let k = 0; k < 3; k++) {
            const v = corners[k];
            const m = n.mag[v] || 1;
            const d = lx * n.vertex[v * 3] + ly * n.vertex[v * 3 + 1] + lz * n.vertex[v * 3 + 2];
            out[i * 3 + k] = hslToRgb(blendLight(f.color, Math.trunc(amb + d / (intensity * m))));
        }
    });
    return out;
}

/** The client draws alpha 0 as opaque and 255 as invisible. */
export const opacityOf = (f: MeshFace): number => (f.alpha ? (255 - f.alpha) / 255 : 1);

/** Axis-aligned bounds in RS units. */
export function bounds(mesh: MeshJson): { min: V3; max: V3 } {
    const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
    for (const v of mesh.vertices) for (let k = 0; k < 3; k++) {
        if (v[k] < min[k]) min[k] = v[k];
        if (v[k] > max[k]) max[k] = v[k];
    }
    return { min, max };
}
