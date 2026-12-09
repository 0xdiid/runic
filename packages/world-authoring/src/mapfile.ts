// Map region (64 x 64 tiles, 4 levels) encoders: the terrain file (group file 0) and the loc file
// (group file 1) of an oldschool dat2 maps index (index 5), unnamed groups keyed (mapX << 8) | mapY
// (runecopy rs/map/MapFileIndex.ts `Dat2MapIndex`). Layouts derived from rs/scene/SceneBuilder.ts:
// `decodeTerrainTile` (line 448, "new" u16 terrain format for oldschool >= 209, line 95) and
// `decodeLocs` (line 537). The two decoders here are ports for the round-trip test.

import { ByteReader, ByteWriter } from "./bytes.ts";

export const REGION_SIZE = 64;
export const LEVELS = 4;

export type Tile = {
    /** 0..255 in height units of 8 (Scene.UNITS_TILE_HEIGHT_BASIS); 0 = flat. Level 0 only sets absolute height. */
    height?: number;
    /** overlay floor id (0 = none); stored as id + 1 */
    overlay?: number;
    /** 0 = full square (the client's shape 1); 1..11 the other tile shapes */
    overlayShape?: number;
    overlayRotation?: number;
    /** 0x1 blocked floor, 0x2 bridge, 0x4 under a roof ("inside"), 0x8 draw lower level */
    renderFlags?: number;
    /** underlay floor id (0 = none); stored as id + 1 */
    underlay?: number;
};

export type Terrain = Map<string, Tile>;

export const tileKey = (level: number, x: number, y: number): string => `${level},${x},${y}`;

export function encodeTerrain(tiles: Terrain): Uint8Array {
    const w = new ByteWriter(64 * 64 * 4 * 3);
    for (let level = 0; level < LEVELS; level++) {
        for (let x = 0; x < REGION_SIZE; x++) {
            for (let y = 0; y < REGION_SIZE; y++) {
                const t = tiles.get(tileKey(level, x, y));
                if (t) {
                    if (t.overlay) {
                        const shape = t.overlayShape ?? 0;
                        const rot = t.overlayRotation ?? 0;
                        if (shape < 0 || shape > 11 || rot < 0 || rot > 3) throw new RangeError("tile shape");
                        w.u16(2 + shape * 4 + rot);
                        w.i16(t.overlay + 1);
                    }
                    if (t.renderFlags) {
                        if (t.renderFlags < 1 || t.renderFlags > 32) throw new RangeError("render flags");
                        w.u16(49 + t.renderFlags);
                    }
                    if (t.underlay) w.u16(81 + t.underlay + 1);
                }
                // explicit height (1 then byte; the client treats byte 1 as 0); 0 would mean "procedural"
                const h = t?.height ?? 0;
                if (h < 0 || h > 255) throw new RangeError("tile height");
                w.u16(1).u8(h === 0 ? 1 : h);
            }
        }
    }
    return w.toBytes();
}

export function decodeTerrain(data: Uint8Array): Terrain {
    const r = new ByteReader(data);
    const tiles: Terrain = new Map();
    for (let level = 0; level < LEVELS; level++) {
        for (let x = 0; x < REGION_SIZE; x++) {
            for (let y = 0; y < REGION_SIZE; y++) {
                const t: Tile = {};
                for (;;) {
                    const v = r.u16();
                    if (v === 0) break;
                    if (v === 1) {
                        const h = r.u8();
                        if (h !== 1 && h !== 0) t.height = h;
                        break;
                    }
                    if (v <= 49) {
                        t.overlay = r.i16() - 1;
                        t.overlayShape = (v - 2) >> 2;
                        t.overlayRotation = (v - 2) & 3;
                    } else if (v <= 81) {
                        t.renderFlags = v - 49;
                    } else {
                        t.underlay = v - 81 - 1;
                    }
                }
                if (Object.keys(t).length) tiles.set(tileKey(level, x, y), t);
            }
        }
    }
    return tiles;
}

export type LocPlacement = {
    id: number;
    level: number;
    /** region-local 0..63 */
    x: number;
    y: number;
    /** LocModelType 0..22 */
    shape: number;
    rotation: number;
};

export function encodeLocs(locs: LocPlacement[]): Uint8Array {
    const byId = new Map<number, LocPlacement[]>();
    for (const l of locs) {
        if (l.x < 0 || l.x > 63 || l.y < 0 || l.y > 63 || l.level < 0 || l.level > 3) throw new RangeError("loc tile");
        if (l.shape < 0 || l.shape > 22 || l.rotation < 0 || l.rotation > 3) throw new RangeError("loc shape");
        const list = byId.get(l.id) ?? [];
        list.push(l);
        byId.set(l.id, list);
    }
    const w = new ByteWriter(locs.length * 4 + 8);
    let lastId = -1;
    for (const id of [...byId.keys()].sort((a, b) => a - b)) {
        if (id <= 0) throw new RangeError("loc id must be positive");
        w.smart3(id - lastId);
        lastId = id;
        const list = byId.get(id)!;
        const pos = (l: LocPlacement) => (l.level << 12) | (l.x << 6) | l.y;
        list.sort((a, b) => pos(a) - pos(b));
        let lastPos = 0;
        const seen = new Set<string>();
        for (const l of list) {
            const p = pos(l);
            const k = `${p}/${l.shape}`;
            if (seen.has(k)) throw new Error(`loc ${id} placed twice with shape ${l.shape} on tile ${l.x},${l.y}`);
            seen.add(k);
            w.usmart(p - lastPos + 1);
            lastPos = p;
            w.u8((l.shape << 2) | l.rotation);
        }
        w.usmart(0);
    }
    w.smart3(0);
    return w.toBytes();
}

export function decodeLocs(data: Uint8Array): LocPlacement[] {
    const r = new ByteReader(data);
    const out: LocPlacement[] = [];
    let id = -1;
    let idDelta: number;
    while ((idDelta = r.smart3()) !== 0) {
        id += idDelta;
        let pos = 0;
        let posDelta: number;
        while ((posDelta = r.usmart()) !== 0) {
            pos += posDelta - 1;
            const attributes = r.u8();
            out.push({
                id,
                level: pos >> 12,
                x: (pos >> 6) & 0x3f,
                y: pos & 0x3f,
                shape: attributes >> 2,
                rotation: attributes & 3,
            });
        }
    }
    return out;
}
