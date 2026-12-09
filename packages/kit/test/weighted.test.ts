// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKit } from "../src/runtime";
import { weightedChoice } from "../src/weighted";

test("integer weights preserve every bucket and zero-weight exclusions", () => {
    const rows = [{ id: "absent", w: 0 }, { id: "a", w: 2 }, { id: "gap", w: 0 }, { id: "b", w: 3 }];
    const choices = Array.from({ length: 5 }, (_, roll) => weightedChoice(rows, r => r.w, bound => { assert.equal(bound, 5); return roll; }).id);
    assert.deepEqual(choices, ["a", "a", "b", "b", "b"]);
});
for (const weights of [[], [0,0], [-1,2], [1.5], [NaN], [Infinity], [4294967296,1]])
    test(`invalid distribution refuses before RNG: ${String(weights)}`, () => {
        let draws = 0;
        assert.throws(() => weightedChoice(weights, w => w, () => { draws++; return 0; })); assert.equal(draws, 0);
    });
for (const draw of [-1, 2, 0.5, NaN, Infinity]) test(`invalid draw refuses: ${draw}`, () => {
    assert.throws(() => weightedChoice([1,1], w => w, () => draw));
});
test("default draw uses the deterministic host and supports its full uint32 domain", () => {
    createKit({ call(method,args) { assert.equal(method,"runtime.randomInt"); assert.deepEqual(args,[4294967296]); return 4294967295; } });
    assert.equal(weightedChoice([4294967295,1], w => w),1);
});
test("weights are captured once before a reentrant draw can change the source array", () => {
    const rows = [{ id: 1, w: 1 }, { id: 2, w: 2 }]; let reads = 0;
    const selected = weightedChoice(rows, r => { reads++; return r.w; }, () => { rows.reverse(); rows[0].w = 99; return 1; });
    assert.equal(selected.id,2); assert.equal(reads,2);
});
