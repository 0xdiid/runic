// GET /api/library: world-authoring's objects/library.ts `libraryIndex()` rows and floors.ts `floorTypes()`. The module
// builds the meshes on import (a few ms); the index is cached for a few seconds so the palette can poll.

import { setOf, type Library, type LibraryFloor, type LibraryObject } from "../../src/model/library.ts";
import { floorTypes } from "../../../../packages/world-authoring/src/floors.ts";
import type { LibraryEntry } from "../../../../packages/world-authoring/src/objects/library.ts";
import { DEFAULT_VISTA_PACK, loadVistaRules } from "../../../../packages/world-authoring/src/vista-build.ts";

/** Imported fresh (`?t=`) on a reload so an edited library shows without a restart. */
const LIBRARY_INDEX = new URL("../../../../packages/world-authoring/src/objects/library.ts", import.meta.url);

type Module = { libraryIndex: () => LibraryEntry[] };

function floors(): LibraryFloor[] {
    return Object.entries(floorTypes()).map(([key, f]) => ({ key, name: f.name, rgb: f.rgb, kind: f.kind, ...(f.blocked ? { blocked: true } : {}), note: f.note }));
}

let cached: { lib: Library; at: number } | undefined;

export async function loadLibrary(force = false): Promise<Library> {
    if (!force && cached && Date.now() - cached.at < 5_000) return cached.lib;
    const mod = (await import(LIBRARY_INDEX.href + (force ? `?t=${Date.now()}` : ""))) as Module;
    const objects: LibraryObject[] = mod.libraryIndex().map((e) => ({ ...e, set: setOf(e) }));
    // the vista rules of the default pack (ADR 0016): the stage draws an exterior room's vista with them
    const rules = loadVistaRules();
    const vista: Library["vista"] = rules && { pack: DEFAULT_VISTA_PACK, rules };
    const lib: Library = { objects, floors: floors(), source: "packages/world-authoring/src/objects/library.ts", ...(vista ? { vista } : {}) };
    cached = { lib, at: Date.now() };
    return lib;
}

/* ------------------------------------------------------------------------------- GET /api/library/meshes */

/** The source `Mesh` (world-authoring model.ts) as JSON: RS model units, x east, y down, z north. */
export type MeshJson = { vertices: Array<[number, number, number]>; faces: Array<{ a: number; b: number; c: number; color: number; renderType?: 0 | 1; priority?: number; alpha?: number }>; priority?: number };
/** One row of `GET /api/library/meshes` (spec §8): the index row plus the meshes the editor renders. */
export type LibraryMeshEntry = {
    key: string;
    name: string;
    category: string;
    footprint: { w: number; h: number };
    shapes: number[];
    solid: boolean;
    /** the walk passes it (absent: not solid) */
    walkable?: boolean;
    budget: number;
    triangles: number;
    mesh: MeshJson;
    cornerMesh?: MeshJson;
    /** loc lighting as the cache stores it; the client lights with ambient + 64 and contrast + 768 */
    ambient: number;
    contrast: number;
    decorDisplacement?: number;
    generated?: boolean;
    /** the object's set (style); model/library.ts setOf names the default */
    set: string;
};
export type LibraryMeshes = { hash: string; objects: LibraryMeshEntry[] };

type MeshModule = {
    libraryObjects: () => Array<{ set?: string; key: string; name: string; category: string; mesh: MeshJson; cornerMesh?: MeshJson; shapes: number[]; sizeX?: number; sizeY?: number; solid?: boolean; walkable?: boolean; ambient?: number; contrast?: number; decorDisplacement?: number; budget: number }>;
};

let meshCache: { lib: LibraryMeshes; body: string; at: number } | undefined;

const meshJson = (m: MeshJson): MeshJson => ({
    vertices: m.vertices.map((v) => [v[0], v[1], v[2]] as [number, number, number]),
    faces: m.faces.map((f) => {
        const o: MeshJson["faces"][number] = { a: f.a, b: f.b, c: f.c, color: f.color };
        if (f.renderType) o.renderType = f.renderType;
        if (f.priority !== undefined) o.priority = f.priority;
        if (f.alpha) o.alpha = f.alpha;
        return o;
    }),
    ...(m.priority !== undefined ? { priority: m.priority } : {}),
});

/** Every library object with its meshes, cached (30 s, or until `force`); `hash` is the sha256 of the body, the ETag. */
export async function loadLibraryMeshes(force = false): Promise<{ lib: LibraryMeshes; body: string }> {
    if (!force && meshCache && Date.now() - meshCache.at < 30_000) return meshCache;
    const mod = (await import(LIBRARY_INDEX.href + (force ? `?t=${Date.now()}` : ""))) as MeshModule;
    const objects: LibraryMeshEntry[] = mod.libraryObjects().map((o) => ({
        key: o.key,
        name: o.name,
        category: o.category,
        footprint: { w: o.sizeX ?? 1, h: o.sizeY ?? 1 },
        shapes: [...o.shapes],
        solid: o.solid !== false,
        ...(o.walkable !== undefined ? { walkable: o.walkable } : {}),
        budget: o.budget,
        triangles: o.mesh.faces.length,
        mesh: meshJson(o.mesh),
        ...(o.cornerMesh ? { cornerMesh: meshJson(o.cornerMesh) } : {}),
        ambient: o.ambient ?? 0,
        contrast: o.contrast ?? 0,
        ...(o.decorDisplacement !== undefined ? { decorDisplacement: o.decorDisplacement } : {}),
        set: setOf(o),
    }));
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(JSON.stringify(objects)).digest("hex").slice(0, 16);
    const lib: LibraryMeshes = { hash, objects };
    meshCache = { lib, body: JSON.stringify(lib), at: Date.now() };
    return meshCache;
}
