import assert from "node:assert/strict";
import { test } from "node:test";

import { describeObjectFx, FX_PARAM, isFxParamKey, objectFxParams, objectFxProblems, paramsToObjectFx, roomFxProblems, roomFxRangeNotes } from "../src/fx.ts";
import { decodeLocDef, encodeLocDef, Shape, type LocDef } from "../src/loc.ts";

const base: LocDef = { id: 61000, name: "Glow cap", models: [{ shape: Shape.NORMAL, model: 5 }], interactive: 1, ambient: 10, contrast: 500 };

test("object fx round-trips through loc params (opcode 249)", () => {
    const fx = { emissive: 0.6, glow: "#7fffd4", effect: "pulse" as const, period: 2.5, particles: "spores" };
    const bytes = encodeLocDef({ ...base, params: objectFxParams(fx) });
    const back = decodeLocDef(61000, bytes);
    assert.deepEqual(paramsToObjectFx(back.params), fx);
    assert.equal(back.name, "Glow cap");
    assert.ok(back.params!.every(([k]) => isFxParamKey(k)));
    for (const effect of ["none", "sway", "shimmer", "flow", "pulse"] as const) {
        assert.equal(paramsToObjectFx(decodeLocDef(1, encodeLocDef({ ...base, params: objectFxParams({ effect }) })).params)?.effect, effect);
    }
    const lit = { emissive: 0.9, glow: "#fff08a", lit: "glow" as const };
    assert.deepEqual(paramsToObjectFx(decodeLocDef(1, encodeLocDef({ ...base, params: objectFxParams(lit) })).params), lit);
    assert.ok(!objectFxParams({ emissive: 1, lit: "all" }).some(([k]) => k === FX_PARAM.lit), "lit all is the default and is not written");
    const partial = decodeLocDef(1, encodeLocDef({ ...base, params: objectFxParams({ emissive: 1 }) }));
    assert.deepEqual(paramsToObjectFx(partial.params), { emissive: 1 });
});

test("without fx a loc encodes byte-identically", () => {
    const plain = encodeLocDef(base);
    assert.deepEqual(encodeLocDef({ ...base, params: objectFxParams(undefined) }), plain);
    assert.deepEqual(encodeLocDef({ ...base, params: [] }), plain);
    assert.equal(paramsToObjectFx(decodeLocDef(1, plain).params), undefined);
});

test("object fx validation", () => {
    assert.deepEqual(objectFxProblems(undefined), []);
    assert.deepEqual(objectFxProblems({ emissive: 0, glow: "#FFaa00", effect: "sway", period: 600, particles: "fire-1" }), []);
    assert.equal(objectFxProblems({ emissive: 2 }).length, 1);
    assert.deepEqual(objectFxProblems({ glow: "#fff08a", lit: "glow" }), []);
    assert.equal(objectFxProblems({ emissive: 1, lit: "glow" }).length, 1, "lit glow needs a glow colour");
    assert.equal(objectFxProblems({ glow: "#fff08a", lit: "some" }).length, 1);
    assert.equal(objectFxProblems({ glow: "red" }).length, 1);
    assert.equal(objectFxProblems({ effect: "spin" }).length, 1);
    assert.equal(objectFxProblems({ period: 0 }).length, 1);
    assert.equal(objectFxProblems({ particles: "bad name" }).length, 1);
    assert.deepEqual(objectFxProblems({ particles: "mist,spray" }), []);
    assert.equal(objectFxProblems({ particles: "mist," }).length, 1);
    assert.equal(objectFxProblems({ bogus: 1 }).length, 1);
    assert.throws(() => objectFxParams({ emissive: 5 }), RangeError);
    assert.match(describeObjectFx({ emissive: 0.5, effect: "sway", period: 3 }), /emissive 0.5, sway 3s/);
});

test("room fx validation", () => {
    for (const ok of [undefined, "lush", "on", "off", "subtle", { look: "lush", bloom: { intensity: 1 } }, { bloom: false, wind: { dir: 90 } }]) assert.deepEqual(roomFxProblems(ok), []);
    assert.equal(roomFxProblems("nope").length, 1);
    assert.equal(roomFxProblems({ bogus: 1, quality: "ultra", water: { strength: "lots" } }).length, 3);
    assert.equal(roomFxProblems(5).length, 1);
    assert.deepEqual(roomFxRangeNotes({ bloom: { intensity: 9 } }).length, 1);
});
