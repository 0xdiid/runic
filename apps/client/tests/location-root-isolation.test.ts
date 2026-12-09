// @test-environment: unit
import assert from 'node:assert/strict';
import { onLocChange } from '../render/render/locs';
import { onLocDel } from '../render/render/locs2';
import type { WebGLOsrsRenderer } from '../render/WebGLOsrsRenderer';

const overrides: WebGLOsrsRenderer['locOverrides'] = new Map();
const rebuilds: string[] = [];
const host = {
    osrsClient: {locTypeLoader: {load: () => ({})}},
    locOverrides: overrides, locSpawns: new Map(), addedLocs: new Map(),
    pendingLocUpdates: new Set(), pendingDoorLocUpdates: new Set(), pendingLocGeometryUpdates: new Set(),
    getLocIdsAtTileAllLevels: () => [],
    scheduleLocGeometryUpdate() {},
    scheduleLocReload(x: number, y: number) { rebuilds.push(`${x},${y}`); },
} as unknown as Parameters<typeof onLocChange>[0];
const source = {x: 3224, y: 3220};
const destination = {x: 3300, y: 3220};
const independent = new Map([
    ['3224,3220,0,200', {newId: 201}],
    ['3224,3220,0,-1', {newId: 0, matchType: 22}],
    ['3300,3220,0,300', {newId: 301}],
    ['3300,3220,0,-1', {newId: 0, matchType: 10}],
    ['3224,3220,1,100', {newId: 102}],
]);
for (const [key, value] of independent) overrides.set(key, value);
overrides.set('3224,3220,0,100', {newId: 109});
const checkIndependent = () => {
    for (const [key, value] of independent) assert.strictEqual(overrides.get(key), value, `${key} retains its layer`);
};
onLocChange(host, 100, 101, source, 0, {newTile: destination, newRotation: 2});
checkIndependent();
assert.equal(overrides.get('3224,3220,0,100')?.newId, 101);
assert.equal(overrides.get('3224,3220,0,100')?.moveToX, destination.x);
assert.deepEqual(new Set(rebuilds), new Set(['50,50', '51,50']));
onLocChange(host, 100, 0, source, 0);
checkIndependent();
assert.equal(overrides.get('3224,3220,0,100')?.newId, 0);
onLocChange(host, 0, 400, source, 0, {newShape: 10});
checkIndependent();
assert.equal(host.locSpawns.get('3224,3220,0')?.id, 400);
console.log('Exact location changes preserve independent roots and shape masks at both endpoints');

// Shared A -> B followed by private B -> C must stay keyed to authored A.
overrides.clear();
onLocChange(host, 100, 101, source, 0, {newRotation: 2});
onLocChange(host, 101, 102, source, 0);
assert.equal(overrides.size, 1);
assert.equal(overrides.get('3224,3220,0,100')?.newId, 102);
assert.equal(host.locOverrides.get('3224,3220,0,100')?.newRotation, 2);
// A continuation at the moved destination keeps the original root and rebuilds it.
overrides.clear();
onLocChange(host, 100, 101, source, 0, {newTile: destination, newRotation: 3});
rebuilds.length = 0;
onLocChange(host, 101, 102, destination, 0);
assert.equal(overrides.size, 1);
assert.equal(overrides.get('3224,3220,0,100')?.moveToX, destination.x);
assert.equal(host.locOverrides.get('3224,3220,0,100')?.newRotation, 3);
assert.deepEqual(new Set(rebuilds), new Set(['50,50', '51,50']));
onLocChange(host, 102, 100, destination, 0, {newTile: source, newRotation: 0});
assert.equal(overrides.get('3224,3220,0,100')?.moveToX, undefined);
assert.equal(overrides.get('3224,3220,0,100')?.newId, 100);
// A declared source takes precedence over a coincident replacement candidate.
overrides.set('3224,3220,0,200', {newId: 100});
onLocChange(host, 100, 103, source, 0);
assert.equal(overrides.get('3224,3220,0,200')?.newId, 100);
assert.equal(overrides.get('3224,3220,0,100')?.newId, 103);
console.log('Chained replacement and movement stay attached to the authored location root');

// Feed renderer state into the actual cache decoder to prove the composed key
// affects authored geometry rather than creating an unused replacement key.
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';
const rendered: Array<{id: number; x: number; y: number}> = [];
const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
    locOverrides: new Map(), locSpawns: new Map(),
    addLoc(_scene: unknown, _plane: number, x: number, y: number, id: number) { rendered.push({id, x, y}); },
});
const decode = (data = new Int8Array([101, 130, 139, 40, 0, 0])) => {
    builder.clearLocOverrides();
    for (const [key, value] of host.locOverrides) {
        const [x, y, plane, id] = key.split(',').map(Number);
        builder.setLocOverride(x - 3214, y - 3210, plane, id, value.newId, value.newRotation,
            value.moveToX === undefined ? undefined : value.moveToX - 3214,
            value.moveToY === undefined ? undefined : value.moveToY - 3210,
            value.seqId, value.seqRandomStart, value.matchType, value.matchRotation);
    }
    rendered.length = 0;
    const scene = {sizeX: 104, sizeY: 104, levels: 4, collisionMaps: []} as unknown as Parameters<SceneBuilder['decodeLocs']>[0];
    builder.decodeLocs(scene, data, 0, 0, LocLoadType.NO_MODELS);
    return rendered.map(p => ({...p}));
};
assert.deepEqual(decode(), [{id: 103, x: 10, y: 10}]);
onLocChange(host, 103, 104, source, 0, {newTile: destination});
assert.deepEqual(decode(), [{id: 104, x: 86, y: 10}]);
onLocChange(host, 104, 0, destination, 0);
assert.deepEqual(decode(), [], 'chained removal suppresses the original cache root');

// Two authored roots survive when A's replacement has B's original ID.
overrides.clear();
host.locSpawns.clear();
const twoRoots = new Int8Array([101,130,139,40,0,100,130,139,0,0,0]);
onLocChange(host,200,201,source,0);
onLocChange(host,100,200,source,0);
assert.deepEqual(decode(twoRoots),[{id:200,x:10,y:10},{id:201,x:10,y:10}]);
onLocChange(host,201,202,source,0);
assert.deepEqual(decode(twoRoots),[{id:200,x:10,y:10},{id:202,x:10,y:10}]);
onLocChange(host,100,0,source,0);
assert.deepEqual(decode(twoRoots),[{id:202,x:10,y:10}]);

// A personal override addressing the authored anchor can bring a moved shared root back.
overrides.clear();
onLocChange(host,100,101,source,0,{newTile:destination,newRotation:2});
onLocChange(host,100,102,source,0);
assert.deepEqual(decode(),[{id:102,x:10,y:10}]);
assert.equal(overrides.get('3224,3220,0,100')?.newRotation,2);
onLocChange(host,102,103,source,0);
assert.deepEqual(decode(),[{id:103,x:10,y:10}]);

// Shared deletion retains a cache root that a later private override can restore.
overrides.clear();
onLocChange(host,100,0,source,0,{newTile:destination,newRotation:2});
assert.deepEqual(decode(),[]);
onLocChange(host,100,102,source,0);
assert.deepEqual(decode(),[{id:102,x:10,y:10}]);
assert.equal(host.locOverrides.get('3224,3220,0,100')?.newRotation,2);
onLocChange(host,102,103,source,0);
assert.deepEqual(decode(),[{id:103,x:10,y:10}]);

// Masks apply to the authored and final anchors, not an intermediate shared destination.
for (const atSource of [false, true]) {
    overrides.clear();
    onLocChange(host,100,101,source,0,{newTile:destination,newRotation:2});
    onLocDel(host,atSource ? source : destination,0,10,0);
    assert.deepEqual(decode(),[], 'both authored and destination masks hide the shared move');
    onLocChange(host,100,102,source,0);
    assert.deepEqual(decode(),atSource ? [] : [{id:102,x:10,y:10}],
        'returning to the authored anchor escapes only the destination mask');
}
