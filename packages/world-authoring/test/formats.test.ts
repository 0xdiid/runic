import assert from "node:assert/strict";
import { test } from "node:test";

import { ByteReader, ByteWriter } from "../src/bytes.ts";
import { decodeLocDef, encodeLocDef, Shape } from "../src/loc.ts";
import { decodeLocs, decodeTerrain, encodeLocs, encodeTerrain, tileKey, type Terrain } from "../src/mapfile.ts";
import { decodeModelV1, encodeModelV1, packHsl, unpackHsl, type Mesh } from "../src/model.ts";


test("smart encodings round-trip at their boundaries", () => {
    const w = new ByteWriter();
    const smart2 = [-64, -1, 0, 63, 64, -65, 16383, -16384];
    const usmart = [0, 127, 128, 32767];
    const smart3 = [0, 32766, 32767, 70000];
    const big = [0, 32766, 32767, 32768, 60839, 0x7fffffff, -1];
    for (const v of smart2) w.smart2(v);
    for (const v of usmart) w.usmart(v);
    for (const v of smart3) w.smart3(v);
    for (const v of big) w.bigSmart(v);
    w.str("Water dispenser");
    const r = new ByteReader(w.toBytes());
    for (const v of smart2) assert.equal(r.smart2(), v);
    for (const v of usmart) assert.equal(r.usmart(), v);
    for (const v of smart3) assert.equal(r.smart3(), v);
    for (const v of big) assert.equal(r.bigSmart(), v);
    assert.equal(r.str(), "Water dispenser");
    assert.equal(r.remaining, 0);
});

test("hsl packing matches the client's 6/3/7 bit layout", () => {
    assert.equal(packHsl(63, 7, 127), 0xffff);
    assert.deepEqual(unpackHsl(packHsl(5, 3, 40)), [5, 3, 40]);
});

const cube: Mesh = {
    vertices: [
        [-64, 0, -64], [64, 0, -64], [64, 0, 64], [-64, 0, 64],
        [-64, -100, -64], [64, -100, -64], [64, -100, 64], [-64, -100, 64],
    ],
    faces: [
        { a: 4, b: 5, c: 6, color: packHsl(0, 0, 60) }, { a: 4, b: 6, c: 7, color: packHsl(0, 0, 60) },
        { a: 0, b: 1, c: 5, color: packHsl(5, 3, 40), renderType: 1, priority: 2 },
        { a: 0, b: 5, c: 4, color: packHsl(5, 3, 40), alpha: 120 },
        { a: 1, b: 2, c: 6, color: packHsl(5, 3, 30) }, { a: 1, b: 6, c: 5, color: packHsl(5, 3, 30) },
    ],
};

test("model v1: encode then the ported ModelData.decodeV1 reads the same mesh", () => {
    const bytes = encodeModelV1(cube);
    assert.equal(bytes[bytes.length - 1], 0xff);
    assert.equal(bytes[bytes.length - 2], 0xff);
    const back = decodeModelV1(bytes);
    assert.deepEqual(back.vertices, cube.vertices);
    assert.equal(back.faces.length, cube.faces.length);
    back.faces.forEach((f, i) => {
        const o = cube.faces[i];
        assert.deepEqual([f.a, f.b, f.c, f.color], [o.a, o.b, o.c, o.color]);
        assert.equal(f.renderType ?? 0, o.renderType ?? 0);
        assert.equal(f.priority, o.priority ?? 0);
        assert.equal(f.alpha ?? 0, o.alpha ?? 0);
    });
    // a plain mesh (no per-face options) uses the model-wide priority and no optional sections
    const plain: Mesh = { vertices: cube.vertices, faces: cube.faces.map((f) => ({ a: f.a, b: f.b, c: f.c, color: f.color })), priority: 3 };
    const back2 = decodeModelV1(encodeModelV1(plain));
    assert.equal(back2.priority, 3);
    assert.equal(back2.faces[0].alpha, undefined);
});

test("loc def: encode then the ported LocType.decodeOpcode reads the same definition", () => {
    const def = {
        id: 61000,
        name: "Water dispenser",
        models: [{ shape: Shape.NORMAL, model: 61000 }],
        sizeX: 1,
        sizeY: 2,
        interactive: 1,
        ambient: 20,
        contrast: 250,
        actions: ["Look at", undefined, "Drink"],
        decorDisplacement: 24,
        modelSize: [128, 140, 128] as [number, number, number],
        offset: [0, -4, 0] as [number, number, number],
    };
    const back = decodeLocDef(def.id, encodeLocDef(def));
    const { sizeX: _sizeX, actions: _actions, ...rest } = def;
    assert.deepEqual({ ...back, actions: undefined }, { ...rest, actions: undefined });
    assert.deepEqual(Array.from(back.actions ?? [], (a) => a ?? null), ["Look at", null, "Drink"]);
    const wall = { id: 61001, name: "Drywall", models: [{ shape: Shape.WALL, model: 1 }, { shape: Shape.WALL_CORNER, model: 2 }], solid: false, interactive: 0 };
    assert.deepEqual(decodeLocDef(wall.id, encodeLocDef(wall)), wall);
});

test("map region: terrain and locs round-trip through the ported SceneBuilder readers", () => {
    const tiles: Terrain = new Map();
    tiles.set(tileKey(0, 10, 10), { overlay: 627, overlayShape: 0, overlayRotation: 0, renderFlags: 4 });
    tiles.set(tileKey(0, 11, 10), { underlay: 233, height: 3 });
    tiles.set(tileKey(1, 5, 5), { overlay: 12, overlayShape: 2, overlayRotation: 3 });
    const back = decodeTerrain(encodeTerrain(tiles));
    assert.deepEqual([...back.entries()].sort(), [...tiles.entries()].sort());
    const locs = [
        { id: 61000, level: 0, x: 10, y: 10, shape: 10, rotation: 1 },
        { id: 61000, level: 0, x: 12, y: 9, shape: 10, rotation: 0 },
        { id: 61005, level: 0, x: 0, y: 0, shape: 0, rotation: 3 },
        { id: 61005, level: 0, x: 0, y: 0, shape: 22, rotation: 0 },
        { id: 1, level: 1, x: 63, y: 63, shape: 4, rotation: 2 },
    ];
    const locsBack = decodeLocs(encodeLocs(locs));
    const key = (l: (typeof locs)[0]) => `${l.id}/${l.level}/${l.x}/${l.y}/${l.shape}/${l.rotation}`;
    assert.deepEqual(locsBack.map(key).sort(), locs.map(key).sort());
});
