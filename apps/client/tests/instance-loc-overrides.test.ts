// @test-environment: unit
import assert from 'node:assert/strict';
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';

const placed: Array<{id: number; x: number; y: number; rotation: number; collision: unknown; seq?: number}> = [];
const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
    locOverrides: new Map(), locTypeLoader: {load: () => ({sizeX: 1, sizeY: 1})},
    addLoc(_scene: unknown, _level: number, x: number, y: number, id: number,
        _type: number, rotation: number, collision: unknown, _load: unknown, seq?: number) {
        placed.push({id, x, y, rotation, collision, seq});
    },
});
const scene = {sizeX: 104, sizeY: 104, levels: 4, collisionMaps: ['ground', 'upper'],
    tileRenderFlags: [[], Array.from({length: 104}, () => new Uint8Array(104))]};
const decodeInstance = builder as unknown as {decodeInstanceLocs(...args: unknown[]): void};
const data = new Int8Array([101, 130, 139, 40, 0, 0]); // id100, tile10,10, shape10
const decode = (rotation = 0) => {
    placed.length = 0;
    decodeInstance.decodeInstanceLocs(scene, data, 1, 16, 16, 0, 8, 8, rotation, LocLoadType.NO_MODELS);
    return placed.map(p => ({...p}));
};
for (let rotation = 0; rotation < 4; rotation++) {
    builder.clearLocOverrides();
    const baseline = decode(rotation)[0];
    assert.equal(baseline.id, 100);
    assert.equal(baseline.rotation, rotation);
    builder.setLocOverride(baseline.x, baseline.y, 1, 100, 101, 3, undefined, undefined, 88, false);
    assert.deepEqual(decode(rotation)[0], {...baseline, id: 101, rotation: 3, seq: 88});
    builder.setLocOverride(baseline.x, baseline.y, 1, 100, 0);
    assert.equal(decode(rotation).length, 0, 'exact removals apply after instance rotation');
    builder.clearLocOverrides();
    builder.setLocOverride(baseline.x, baseline.y, 1, -1, 0, undefined, undefined, undefined, undefined, undefined, 22);
    assert.equal(decode(rotation).length, 1, 'another shape does not suppress the object');
    builder.setLocOverride(baseline.x, baseline.y, 1, -1, 0, undefined, undefined, undefined, undefined, undefined, 10, rotation);
    assert.equal(decode(rotation).length, 0, 'matching wildcard suppresses the authored object');
    builder.clearLocOverrides();
    builder.setLocOverride(baseline.x, baseline.y, 1, 100, 101, 2, 30, 30);
    scene.tileRenderFlags[1][30][30] = 2;
    assert.deepEqual(decode(rotation)[0], {id: 101, x: 30, y: 30, rotation: 2, collision: 'ground', seq: undefined});
    builder.setLocOverride(30, 30, 1, -1, 0, undefined, undefined, undefined, undefined, undefined, 10);
    assert.equal(decode(rotation).length, 0, 'destination layer masks moved instance geometry');
    builder.clearLocOverrides();
    assert.deepEqual(decode(rotation)[0], baseline, 'reset restores authored geometry');
    builder.setLocOverride(baseline.x, baseline.y, 1, 100, 101, 0, 104, 104);
    assert.equal(decode(rotation).length, 0, 'out-of-scene moves do not submit geometry');
}
console.log('Instance templates apply location replacements, removals and moved destination masks after rotation');
