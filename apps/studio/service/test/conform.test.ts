// tools.ts `conform`: the tools are not strict, so the service fills what the model leaves out.
import assert from "node:assert/strict";
import { test } from "node:test";

import { conformInput, objectTools, roomTools } from "../src/ai/tools.ts";

test("no tool is strict (strict grammars for these schemas are too large for the API)", () => {
    assert.ok([...roomTools(), ...objectTools()].every((t) => t.strict === undefined));
});

test("missing fields get their defaults; present values are kept as given", () => {
    const out = conformInput("submit_object", {
        variant: "B",
        spec: { key: "mossyShrine", name: "Mossy shrine", footprint: { w: 2 }, parts: [{ prim: "cylinder", centre: [64, 64], yMin: 0, yMax: 100, radius: 30, colour: "stone" }, { prim: "blob", min: [0, 0, 0], max: [128, 60, 128], colour: "moss" }, { prim: "cylinderX", min: [0, 0, 0], max: [128, 20, 20], colour: "oak" }, { prim: "cone", centre: [64, 64], yMin: 100, yMax: 160, radius: 30, colour: "thatch" }] },
    }) as { variant: string; spec: Record<string, any> };
    assert.equal(out.variant, "B");
    const s = out.spec;
    assert.equal(s.key, "mossyShrine");
    assert.deepEqual(s.footprint, { w: 2, h: 1 });
    assert.deepEqual(s.actions, []);
    assert.deepEqual(s.corner, []);
    assert.equal(s.wobble, 0);
    const [cyl, blob, log, cone] = s.parts;
    assert.equal(cyl.radiusTop, 30, "a cylinder's top radius defaults to its bottom radius");
    assert.equal(cyl.segments, 8);
    assert.deepEqual(cyl.shape, { taper: 1, lean: [0, 0], yaw: 0 });
    assert.equal(cyl.flat, false);
    assert.equal(blob.segments, 7);
    assert.equal(blob.lumpy, 0.15);
    assert.equal(blob.seated, true);
    assert.equal(log.segments, 8);
    assert.equal(log.dir, "");
    assert.equal(cone.radiusTop, 0);
    assert.ok(!("bevel" in cyl), "a part only carries its own branch's fields");
});

test("wrong types fall back, numeric strings are read, unknown keys are dropped", () => {
    const out = conformInput("submit_changes", { title: "Pond", ops: [{ type: "place", placement: { object: "rowboat", x: "4", y: 5, rot: 9, extra: 1 } }], junk: true }) as Record<string, any>;
    assert.equal(out.feasible, true);
    assert.deepEqual(out.newObjects, []);
    assert.ok(!("junk" in out));
    assert.deepEqual(out.ops[0], { type: "place", placement: { object: "rowboat", x: 4, y: 5, rot: 0, shape: -1 } });
});

test("ops pick their branch by type", () => {
    const out = conformInput("submit_changes", { ops: [{ type: "move", at: { object: "barrel", x: 1, y: 1 }, x: 2 }, { type: "setSpawn", x: 3, y: 3 }] }) as Record<string, any>;
    assert.deepEqual(out.ops[0], { type: "move", at: { object: "barrel", x: 1, y: 1 }, x: 2, y: 0 });
    assert.deepEqual(out.ops[1], { type: "setSpawn", x: 3, y: 3, facing: "north" });
});
