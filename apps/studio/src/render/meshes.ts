// The library's meshes in three.js: `GET /api/library/meshes` (the source `Mesh` JSON of every object),
// turned into lit BufferGeometry (light.ts: the client's normals, light and HSL table, baked into vertex
// colours, so a MeshBasicMaterial shows the game's colours unchanged). One geometry per object, shape
// variant, rotation and mirror, shared by every placement that uses it. Space: RS units → tiles, x east,
// y up, z south (a tile is 1 × 1; north is -z).

import * as THREE from "three";

import { litColours, normals, opacityOf, rsRotate, LIGHT, transform, type MeshJson } from "./light.ts";

export type LibraryMeshEntry = {
    key: string;
    name: string;
    category: string;
    footprint: { w: number; h: number };
    shapes: number[];
    solid: boolean;
    budget: number;
    triangles: number;
    mesh: MeshJson;
    cornerMesh?: MeshJson;
    ambient: number;
    contrast: number;
    decorDisplacement?: number;
    generated?: boolean;
};
export type LibraryMeshes = { hash: string; objects: LibraryMeshEntry[] };

// Colours here are the game's sRGB values, passed through untouched: no linear conversion on input, and the
// renderers output with LinearSRGBColorSpace (no conversion on output).
THREE.ColorManagement.enabled = false;

let pending: Promise<LibraryMeshes> | null = null;
/** One fetch per page (the service answers 304 to a reload with the same hash). */
export function fetchMeshes(): Promise<LibraryMeshes> {
    if (!pending) {
        pending = fetch("/api/library/meshes").then(async (r) => {
            if (!r.ok) throw new Error(`GET /api/library/meshes: ${r.status}`);
            return (await r.json()) as LibraryMeshes;
        });
        pending.catch(() => (pending = null));
    }
    return pending;
}

const U = 1 / 128;

/** Positions (tiles) and RGBA colours for `mesh` lit with `light`; faces sorted opaque first, two groups. */
function fill(geo: THREE.BufferGeometry, mesh: MeshJson, colours: Int32Array): void {
    const order = mesh.faces.map((_, i) => i).sort((a, b) => (opacityOf(mesh.faces[a]) < 1 ? 1 : 0) - (opacityOf(mesh.faces[b]) < 1 ? 1 : 0));
    const n = mesh.faces.length;
    const pos = new Float32Array(n * 9);
    const col = new Float32Array(n * 12);
    let opaque = 0;
    order.forEach((fi, j) => {
        const f = mesh.faces[fi];
        const op = opacityOf(f);
        if (op >= 1) opaque++;
        const vs = [f.a, f.b, f.c];
        for (let k = 0; k < 3; k++) {
            const v = mesh.vertices[vs[k]];
            pos[j * 9 + k * 3] = v[0] * U;
            pos[j * 9 + k * 3 + 1] = -v[1] * U;
            pos[j * 9 + k * 3 + 2] = -v[2] * U;
            const rgb = colours[fi * 3 + k];
            col[j * 12 + k * 4] = ((rgb >> 16) & 255) / 255;
            col[j * 12 + k * 4 + 1] = ((rgb >> 8) & 255) / 255;
            col[j * 12 + k * 4 + 2] = (rgb & 255) / 255;
            col[j * 12 + k * 4 + 3] = op;
        }
    });
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 4));
    geo.clearGroups();
    geo.addGroup(0, opaque * 3, 0);
    if (opaque < n) geo.addGroup(opaque * 3, (n - opaque) * 3, 1);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
}

/** Re-light an existing geometry built by `lit` (same face order) for a model spun by `yaw` (turntables). */
export function relight(geo: THREE.BufferGeometry, e: LibraryMeshEntry, yaw: number): void {
    const mesh = e.mesh;
    const cache = geo.userData as { n?: ReturnType<typeof normals>; order?: number[] };
    if (!cache.n) cache.n = normals(mesh);
    if (!cache.order) cache.order = mesh.faces.map((_, i) => i).sort((a, b) => (opacityOf(mesh.faces[a]) < 1 ? 1 : 0) - (opacityOf(mesh.faces[b]) < 1 ? 1 : 0));
    const colours = litColours(mesh, cache.n, e.ambient, e.contrast, rsRotate(LIGHT, -yaw));
    const attr = geo.getAttribute("color") as THREE.BufferAttribute;
    const col = attr.array as Float32Array;
    cache.order.forEach((fi, j) => {
        for (let k = 0; k < 3; k++) {
            const rgb = colours[fi * 3 + k];
            col[j * 12 + k * 4] = ((rgb >> 16) & 255) / 255;
            col[j * 12 + k * 4 + 1] = ((rgb >> 8) & 255) / 255;
            col[j * 12 + k * 4 + 2] = (rgb & 255) / 255;
        }
    });
    attr.needsUpdate = true;
}

const geoCache = new Map<string, THREE.BufferGeometry>();

/** The lit geometry of `e` at a quarter-turn rotation (corner model and mirror for WALL_CORNER halves). */
export function lit(e: LibraryMeshEntry, rot: number, opts: { corner?: boolean; mirror?: boolean } = {}): THREE.BufferGeometry {
    const k = `${e.key}|${opts.corner ? "c" : "m"}|${rot & 3}|${opts.mirror ? 1 : 0}`;
    let g = geoCache.get(k);
    if (g) return g;
    const src = opts.corner && e.cornerMesh ? e.cornerMesh : e.mesh;
    const mesh = transform(src, rot, !!opts.mirror);
    g = new THREE.BufferGeometry();
    fill(g, mesh, litColours(mesh, normals(mesh), e.ambient, e.contrast));
    geoCache.set(k, g);
    return g;
}

/** A fresh (uncached) geometry for a turntable: the rotation-0 model, re-lit per frame with `relight`. */
export function turntableGeometry(e: LibraryMeshEntry): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    fill(g, e.mesh, litColours(e.mesh, normals(e.mesh), e.ambient, e.contrast));
    return g;
}

/** Shared materials: [opaque, translucent]; vertex colours carry the lit RGB and the face opacity. */
export const MATERIALS: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial] = [
    new THREE.MeshBasicMaterial({ vertexColors: true }),
    new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }),
];

/** The ghost of a placement being armed or dragged: a tint over the lit colours. */
export function ghostMaterials(tint: number, opacity: number): [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial] {
    const m = new THREE.MeshBasicMaterial({ vertexColors: true, color: tint, transparent: true, opacity, depthWrite: false });
    return [m, m];
}
