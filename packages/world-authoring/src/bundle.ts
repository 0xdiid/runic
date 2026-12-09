// A room bundle (docs/mvd/ROOM-BUILDER-SPEC.md §2 "Bundle", "Pin"): the build output for one room, every
// byte of it content-addressed. Files: terrain.bin and locs.bin (the two files of the room's map region,
// exactly what the world cache carries for that region), host.json (what a client needs to play the room:
// blocked tiles, wall edges, specials, narration), room.json (the room file as built, without its
// workflow fields), and manifest.json listing the others with their SHA-256 and the bundle hash, which is
// sha256 of the sorted file hashes, one per line, newline-terminated. The pin is the registry uri:
//   mvd:room/<slug>#sha256=<bundle hash>;osrs.anchor=x,y,l;osrs.bounds=x0,y0,x1,y1
// Ids inside terrain.bin/locs.bin follow the library order (loc FIRST_LOC_ID + index) and the stock
// cache's last floor ids (rev 237), so a bundle hash depends on the room file and the library, never on
// which other rooms are built with it.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { floorTypes, GROUND_FLOOR, isBlockedFloor } from "./floors.ts";
import { Shape } from "./loc.ts";
import { encodeLocs, encodeTerrain, tileKey, type LocPlacement, type Terrain, type Tile } from "./mapfile.ts";
import { FIRST_VISTA_LOC_ID, roomVista, vistaSquare } from "./vista-build.ts";
import { anchorAndBounds, groundOf, hintsString, hostData, Library, regionOf, resolvePlacements, serializeRoom, type HostData, type Room } from "./room.ts";

/** first ids of our ranges; the stock cache ends at loc 60839 / model 60119 / overlay 626 / underlay 232 */
export const FIRST_LOC_ID = 61000;
export const FIRST_MODEL_ID = 61000;
export const STOCK_LAST_OVERLAY = 626;
export const STOCK_LAST_UNDERLAY = 232;
/** Render flag on every indoor room tile (and an outdoor room's roofed ones): "inside", under a roof. */
const INSIDE = 0x4;
/** Render flag on a floor no one walks on (water): the client's CollisionMap.setBlockedByFloor. */
const BLOCKED_FLOOR = 0x1;
/**
 * The library prefix every bundle records (`manifest.library.objects`): the 27 objects of the prologue
 * library its first bundles were built with. A bundle's loc ids index into the library's first
 * max(this, highest used + 1) objects; appending objects to the library never changes an existing
 * bundle's manifest (the lobby's on-chain pin names the manifest's sha256).
 */
export const PROLOGUE_LIBRARY = 27;

export const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

/** The bundle hash: sha256 over the sorted lowercase file hashes, each followed by "\n". */
export function bundleHash(fileHashes: string[]): string {
    return sha256([...fileHashes].map((h) => h.toLowerCase()).sort().join("\n") + "\n");
}

export const pinOf = (slug: string, hash: string, hints: string): string => `mvd:room/${slug}#sha256=${hash};${hints}`;

export type ParsedPin = { slug: string; hash: string; anchor?: { x: number; y: number; level: number }; bounds?: { x0: number; y0: number; x1: number; y1: number } };

export function parsePin(uri: string): ParsedPin | undefined {
    const m = /^mvd:room\/([a-z][a-z0-9-]*)#sha256=([0-9a-f]{64})(?:;(.*))?$/.exec(uri.trim());
    if (!m) return undefined;
    const out: ParsedPin = { slug: m[1], hash: m[2] };
    for (const part of (m[3] ?? "").split(";")) {
        const kv = /^osrs\.(anchor|bounds)=(.+)$/.exec(part);
        if (!kv) continue;
        const n = kv[2].split(",").map(Number);
        if (kv[1] === "anchor" && n.length >= 2 && n.every(Number.isFinite)) out.anchor = { x: n[0], y: n[1], level: n[2] ?? 0 };
        if (kv[1] === "bounds" && n.length === 4 && n.every(Number.isFinite)) out.bounds = { x0: n[0], y0: n[1], x1: n[2], y1: n[3] };
    }
    return out;
}

/** Floor ids: library order, overlays after the stock's last overlay, underlays after its last underlay. */
export function floorIds(): Record<string, number> {
    let overlay = STOCK_LAST_OVERLAY;
    let underlay = STOCK_LAST_UNDERLAY;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(floorTypes())) out[k] = v.kind === "overlay" ? ++overlay : ++underlay;
    return out;
}

export type BundleManifest = {
    schema: 1;
    slug: string;
    name: string;
    region: { mapX: number; mapY: number; id: number; originX: number; originY: number; level: number; w: number; h: number };
    anchor: { x: number; y: number; level: number };
    bounds: { x0: number; y0: number; x1: number; y1: number };
    hints: string;
    files: Record<string, { sha256: string; bytes: number }>;
    hash: string;
    pin: string;
    /** objects: the library prefix the loc ids index into (libraryPrefix), not the library's whole length */
    library: { objects: number; firstLocId: number; firstModelId: number; placements: number; triangles: number };
    vista?: { seed: number; sides: Record<string, string>; locs: number; firstLocId: number };
    /** world format 2, rooms with a content.json only (absent otherwise, so an old manifest is unchanged): the world pack it runs against */
    content?: { sha256: string; worldPack: string };
};

export type Bundle = {
    slug: string;
    hash: string;
    pin: string;
    manifest: BundleManifest;
    files: Record<string, Uint8Array>;
    terrain: Uint8Array;
    locs: Uint8Array;
    host: HostData;
};

export function regionFiles(room: Room, lib: Library): { terrain: Uint8Array; locs: Uint8Array; placements: number; vistaLocs?: number } {
    const r = regionOf(room);
    const ids = floorIds();
    const tiles: Terrain = new Map();
    const inside = (x: number, y: number) => x >= r.originX && x < r.originX + room.size.w && y >= r.originY && y < r.originY + room.size.h;
    // an outdoor room's ground: around the room and under its overlay tiles (indoors: dusk around, nothing under)
    const types = floorTypes();
    const ground = groundOf(room);
    if (ground && types[ground]?.kind !== "underlay") throw new Error(`${room.slug}: ground ${ground} is not an underlay`);
    const roofed = new Set(room.outdoor?.roofed ?? []);
    // an exterior room (ADR 0016): the vista fills its square round it, scenery included
    const vista = room.vista ? vistaSquare(room, lib, 0, 0, r.level) : undefined;
    for (let x = 0; x < 64; x++) {
        for (let y = 0; y < 64; y++) {
            if (!inside(x, y)) {
                tiles.set(tileKey(r.level, x, y), vista?.tiles.get(tileKey(r.level, x, y)) ?? { underlay: ids[ground ?? GROUND_FLOOR] });
                continue;
            }
            const local = `${x - r.originX},${y - r.originY}`;
            const key = room.floor.tiles?.[local] ?? room.floor.default;
            const type = types[key];
            if (!type) throw new Error(`${room.slug}: unknown floor type ${key}`);
            const flags = (room.outdoor && !roofed.has(local) ? 0 : INSIDE) | (isBlockedFloor(key) ? BLOCKED_FLOOR : 0);
            const t: Tile = type.kind === "overlay" ? { overlay: ids[key], overlayShape: 0 } : { underlay: ids[key] };
            if (type.kind === "overlay") {
                const cut = room.floor.shapes?.[local];
                if (cut) {
                    t.overlayShape = cut.shape;
                    t.overlayRotation = cut.rot;
                }
                if (ground) t.underlay = ids[ground];
            }
            if (flags) t.renderFlags = flags;
            const height = room.heights?.[local];
            if (height) t.height = height;
            tiles.set(tileKey(r.level, x, y), t);
        }
    }
    const locs: LocPlacement[] = [];
    for (const pl of resolvePlacements(room, lib)) {
        if (!pl.lib) throw new Error(`${room.slug}: unknown object ${pl.object}`);
        if (!pl.lib.shapes.includes(pl.shape)) throw new Error(`${room.slug}: ${pl.object} has no shape ${pl.shape}`);
        locs.push({ id: FIRST_LOC_ID + lib.indexOf(pl.object), level: r.level, x: r.originX + pl.x, y: r.originY + pl.y, shape: pl.shape, rotation: pl.rot });
    }
    const placements = locs.length;
    if (vista) locs.push(...vista.locs);
    return { terrain: encodeTerrain(tiles), locs: encodeLocs(locs), placements, ...(vista ? { vistaLocs: vista.locs.length } : {}) };
}

/** The library prefix a bundle's loc ids index into: at least the prologue's 27, more when the room uses a later object. */
export function libraryPrefix(room: Room, lib: Library): number {
    let n = PROLOGUE_LIBRARY;
    for (const p of resolvePlacements(room, lib)) n = Math.max(n, lib.indexOf(p.object) + 1);
    if (room.vista) for (const l of roomVista(room, lib).locs) n = Math.max(n, lib.indexOf(l.object) + 1);
    return n;
}

/** room.json as built: the presentation, without the workflow fields (status, chain, notes). */
export function builtRoomJson(room: Room): string {
    const { status: _s, chain: _c, notes: _n, ...rest } = room;
    return serializeRoom(rest as Room);
}

/**
 * The bundle of a room. `content` (world format 2, content/pack.ts bundleContent): the room's content.json bytes,
 * added as a bundle file, and the world pack recorded in the manifest. Without it (every room without a
 * content.json) the bundle is byte-identical to before format 2.
 */
export function buildBundle(room: Room, lib: Library = new Library(), content?: { json: Uint8Array; pack: { name: string; sha256: string } }): Bundle {
    const r = regionOf(room);
    const { terrain, locs, placements, vistaLocs } = regionFiles(room, lib);
    const host = hostData(room, lib);
    const files: Record<string, Uint8Array> = {
        "terrain.bin": terrain,
        "locs.bin": locs,
        "host.json": new TextEncoder().encode(JSON.stringify(host, null, 2) + "\n"),
        "room.json": new TextEncoder().encode(builtRoomJson(room)),
        ...(content ? { "content.json": content.json } : {}),
    };
    const hashes: BundleManifest["files"] = {};
    for (const [name, data] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) hashes[name] = { sha256: sha256(data), bytes: data.length };
    const hash = bundleHash(Object.values(hashes).map((f) => f.sha256));
    const hints = hintsString(room);
    const pin = pinOf(room.slug, hash, hints);
    const { anchor, bounds } = anchorAndBounds(room);
    let triangles = 0;
    for (const pl of resolvePlacements(room, lib)) triangles += (pl.shape === Shape.WALL_CORNER && pl.lib?.cornerMesh ? pl.lib.cornerMesh : pl.lib!.mesh).faces.length;
    const manifest: BundleManifest = {
        schema: 1,
        slug: room.slug,
        name: room.name,
        region: { mapX: r.mapX, mapY: r.mapY, id: (r.mapX << 8) | r.mapY, originX: r.originX, originY: r.originY, level: r.level, w: room.size.w, h: room.size.h },
        anchor,
        bounds,
        hints,
        files: hashes,
        hash,
        pin,
        library: { objects: libraryPrefix(room, lib), firstLocId: FIRST_LOC_ID, firstModelId: FIRST_MODEL_ID, placements, triangles },
        // exterior rooms only (absent otherwise, so an old manifest is unchanged): the vista's scenery in this square
        ...(vistaLocs !== undefined ? { vista: { seed: room.vista!.seed, sides: room.vista!.sides, locs: vistaLocs, firstLocId: FIRST_VISTA_LOC_ID } } : {}),
        ...(content ? { content: { sha256: content.pack.sha256, worldPack: content.pack.name } } : {}),
    };
    return { slug: room.slug, hash, pin, manifest, files, terrain, locs, host };
}

/** Write a bundle under `<outRoot>/<slug>/<hash>/`; returns that directory. Idempotent (same bytes). */
export function writeBundle(outRoot: string, b: Bundle): string {
    const dir = path.join(outRoot, b.slug, b.hash);
    mkdirSync(dir, { recursive: true });
    for (const [name, data] of Object.entries(b.files)) writeFileSync(path.join(dir, name), data);
    writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(b.manifest, null, 2) + "\n");
    return dir;
}

/** Re-hash the files of a bundle directory against its manifest; throws on the first mismatch. */
export function verifyBundleDir(dir: string): BundleManifest {
    const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as BundleManifest;
    for (const [name, f] of Object.entries(manifest.files)) {
        const h = sha256(readFileSync(path.join(dir, name)));
        if (h !== f.sha256) throw new Error(`${dir}/${name}: sha256 ${h}, manifest says ${f.sha256}`);
    }
    const h = bundleHash(Object.values(manifest.files).map((f) => f.sha256));
    if (h !== manifest.hash) throw new Error(`${dir}: bundle hash ${h}, manifest says ${manifest.hash}`);
    return manifest;
}
