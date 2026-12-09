import { ROOMS } from "./fixtures.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { heightCap, libraryIndex, libraryObjects, STOREY, TALL_BUDGET, TALL_MAX } from "../src/objects/library.ts";
import { decodeModelV1, encodeModelV1 } from "../src/model.ts";
import { Library, loadRoom, overlapReport } from "../src/room.ts";

test("every library object is within its budget, under the 400-triangle ceiling, and survives the model codec", () => {
    const objects = libraryObjects();
    assert.equal(objects.length, 32, "the framework's 27 office objects and 5 outdoor ones");
    for (const o of objects) {
        assert.ok(o.mesh.faces.length <= o.budget, `${o.key} ${o.mesh.faces.length} > ${o.budget}`);
        assert.ok(o.mesh.faces.length <= 400, o.key);
        const back = decodeModelV1(encodeModelV1(o.mesh));
        assert.equal(back.faces.length, o.mesh.faces.length, o.key);
        assert.deepEqual(back.vertices, o.mesh.vertices, o.key);
        for (const f of o.mesh.faces) assert.ok(f.a !== f.b && f.b !== f.c && f.a !== f.c, `${o.key}: degenerate face`);
        // nothing below the floor, nothing taller than its cap: one storey unless it declares more (trees), never over TALL_MAX
        assert.ok(heightCap(o) <= TALL_MAX, o.key);
        if (heightCap(o) > STOREY) assert.ok(o.budget <= TALL_BUDGET, `${o.key}: a tall object's budget`);
        for (const v of o.mesh.vertices) assert.ok(v[1] <= 0 && v[1] >= -heightCap(o), `${o.key}: vertex y ${v[1]}`);
    }
});

test("the library index is the editor's palette: one row per object, footprints, shapes, categories, no meshes", () => {
    const index = libraryIndex();
    assert.equal(index.length, 32);
    assert.equal(new Set(index.map((e) => e.key)).size, 32, "keys are unique");
    const by = new Map(index.map((e) => [e.key, e]));
    assert.deepEqual(by.get("conferenceTable")!.footprint, { w: 2, h: 3 });
    assert.deepEqual(by.get("drywall")!.shapes, [0, 2]);
    assert.equal(by.get("drywall")!.category, "wall");
    assert.equal(by.get("glassDoor")!.solid, false);
    assert.equal(by.get("papers")!.solid, false);
    assert.equal(by.get("clock")!.category, "wall-decoration");
    assert.equal(by.get("plant")!.category, "plant");
    assert.ok(index.every((e) => e.rotations.length === 4 && e.triangles > 0 && e.triangles <= e.budget && !("mesh" in e)));
    // the order is the id order: never reorder (bundles name loc ids by it)
    assert.deepEqual(index.slice(0, 3).map((e) => e.key), ["drywall", "partition", "glassWall"]);
    assert.equal(index[26].key, "plant", "the prologue's 27 keep ids 0..26");
    assert.deepEqual(index.slice(27, 32).map((e) => e.key), ["fence", "oakTree", "pineTree", "rock", "flowers"]);
    // walk-through decoration, a blocking fence, tall trees within the cap
    assert.equal(by.get("flowers")!.solid, false);
    assert.equal(by.get("flowers")!.walkable, true);
    assert.equal(by.get("fence")!.walkable, false);
    assert.deepEqual(by.get("fence")!.shapes, [0, 2]);
    assert.equal(by.get("desk")!.walkable, false);
    assert.equal(by.get("glassDoor")!.walkable, true);
    assert.ok(by.get("oakTree")!.height > STOREY && by.get("oakTree")!.height <= by.get("oakTree")!.maxHeight);
    assert.ok(by.get("pineTree")!.height > STOREY && by.get("pineTree")!.height <= by.get("pineTree")!.maxHeight);
    assert.equal(by.get("desk")!.maxHeight, STOREY);
});

test("no overlap offenders: no coplanar overlapping faces or intersecting primitives in any model, none across the placed office", () => {
    const r = overlapReport(loadRoom(ROOMS, "office"), new Library());
    assert.deepEqual(r.model.map((o) => `${o.where}: ${o.detail}`), []);
    assert.deepEqual(r.scene.map((o) => `${o.where}: ${o.detail}`), []);
});
