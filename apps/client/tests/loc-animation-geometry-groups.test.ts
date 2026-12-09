// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Exercise the production geometry baking/grouping without starting a browser worker.
const path = "../render/loader/SdMapDataLoader.ts";
const source = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest, true);
const functions = source.statements.filter(node => ts.isFunctionDeclaration(node) &&
    ["addLocEntities", "addLocAnimationFrames"].includes(node.name?.text ?? ""));
const code = ts.transpileModule(functions.map(node => node.getText(source)).join("\n"),
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const bake = new Function("isDoorLocType", "isLowDetail", "NULL_DRAW_RANGE",
    `${code}; return addLocEntities;`)(() => false, () => false, [0, 0]);
const baked: number[] = [];
const loader = {
    locTypeLoader: { load: (id: number) => ({ id, sizeX: 1, sizeY: 1 }) },
    seqTypeLoader: { load: () => ({ isSkeletalSeq: () => true, getSkeletalDuration: () => 2 }) },
    getModelAnimated: (_: unknown, type: number, rotation: number, seq: number, frame: number) => {
        baked.push(seq);
        return { geometry: seq * 100 + type * 10 + rotation + frame };
    },
};
const buffer = { addModelAnimFrame: (model: { geometry: number }, alpha: boolean) =>
    alpha ? [0, 0] : [model.geometry, 1] };
const scene = { levels: 2,
    tileRenderFlags: Array.from({ length: 2 }, () => Array.from({ length: 8 }, () => new Int32Array(8))),
    tileHeights: Array.from({ length: 2 }, () => Array.from({ length: 8 }, () => new Int32Array(8))) };
const loc = (seqId: number, rotation = 0, type = 10, id = 59553) => ({ level: 1,
    entity: { id, type, rotation, tileX: 2, tileY: 2, seqId } });

for (const sequences of [[13376, 13379, 13382], [13382, 13379, 13376]]) {
    baked.length = 0;
    const groups = Array.from(bake(true, loader, {}, scene, [], [], buffer,
        [...sequences.map(seq => loc(seq)), loc(sequences[0])])) as any[];
    assert.equal(groups.length, 3, "independent poses must not share baked geometry");
    assert.deepEqual(groups.map(group => group.locs.length), [2, 1, 1],
        "identical sequences still reuse geometry");
    for (const group of groups) {
        for (const entry of group.locs) {
            assert.equal(group.anim.frames[0][0], entry.entity.seqId * 100 + 100,
                "each object draws frames baked from its own sequence, regardless of order");
        }
    }
    assert.equal(baked.length, 6, "bake each sequence once, not once per object");
}
assert.equal(Array.from(bake(true, loader, {}, scene, [], [], buffer,
    [loc(13376), loc(13376, 1), loc(13376, 0, 11), loc(13376, 0, 10, 59554)])).length, 4,
    "model identity, shape and rotation remain separate");
console.log("Independent object sequences retain their own baked animation geometry");
