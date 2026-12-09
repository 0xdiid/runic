// @test-environment: unit
import assert from 'node:assert/strict';
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';

// Decode a real cache-format location record (id 100, tile 10,10, shape 10).
// Capture geometry submissions at addLoc so no model/cache/browser setup is needed.
const data = new Int8Array([101, 130, 139, 40, 0, 0]);
const placed: Array<{id: number; x: number; y: number; rotation: number; seq?: number}> = [];
const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
    locOverrides: new Map(), locSpawns: new Map(),
    addLoc(_scene: unknown, _level: number, x: number, y: number, id: number,
        _type: number, rotation: number, _collision: unknown, _load: unknown, seq?: number) {
        placed.push({id, x, y, rotation, seq});
    },
});
const scene = {sizeX: 104, sizeY: 104, levels: 4, collisionMaps: []} as unknown as Parameters<SceneBuilder['decodeLocs']>[0];
const decode = () => {
    placed.length = 0;
    builder.decodeLocs(scene, data, 0, 0, LocLoadType.NO_MODELS);
    return placed.map(value => ({...value}));
};
const source = () => {
    builder.clearLocOverrides();
    builder.setLocOverride(10, 10, 0, 100, 101, 1, 20, 10);
};
source();
assert.deepEqual(decode(), [{id: 101, x: 20, y: 10, rotation: 1, seq: undefined}]);
for (const [shape, rotation, hidden] of [[10, undefined, true], [22, undefined, false], [10, 0, false], [10, 1, true]] as const) {
    source();
    builder.setLocOverride(20, 10, 0, -1, 0, undefined, undefined, undefined, undefined, undefined, shape, rotation);
    assert.equal(decode().length, hidden ? 0 : 1, 'destination masks match the arriving shape and rotation');
}
source();
builder.setLocOverride(20, 10, 0, 101, 102, 2, undefined, undefined, 77, false);
assert.deepEqual(decode(), [{id: 102, x: 20, y: 10, rotation: 2, seq: 77}]);
source();
builder.setLocOverride(20, 10, 0, 999, 0);
assert.equal(decode()[0].id, 101, 'an unrelated destination root does not hide the moved object');
source();
builder.setLocOverride(20, 10, 1, -1, 0);
assert.equal(decode().length, 1, 'destination masking remains plane scoped');
source();
assert.equal(decode()[0].id, 101, 'clearing the destination overlay restores the moved source');
builder.clearLocOverrides();
assert.deepEqual(decode(), [{id: 100, x: 10, y: 10, rotation: 0, seq: undefined}], 'clearing the move restores the authored source');
console.log('Moved location geometry respects destination identity, shape, orientation and removal');
