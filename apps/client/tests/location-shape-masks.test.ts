// @test-environment: unit
import assert from 'node:assert/strict';
import { onLocAddChange } from '../render/render/locs';
import { onLocDel, onZoneReset } from '../render/render/locs2';
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';
const host = {
    instanceActive: false, addedLocs: new Map(), locOverrides: new Map(), locSpawns: new Map(),
    gamemodeWorldLocOverrideKeys: new Set(), gamemodeWorldLocSpawnKeys: new Set(),
    osrsClient: {locTypeLoader: {load: () => ({})}},
    scheduleLocGeometryUpdate() {}, getLocIdsAtTileAllLevels: () => [],
} as unknown as Parameters<typeof onLocAddChange>[0];
const rendered: number[] = [];
const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
    locOverrides: new Map(), locSpawns: new Map(),
    addLoc(_scene: unknown, _plane: number, _x: number, _y: number, id: number) { rendered.push(id); },
});
const scene = {sizeX: 104, sizeY: 104, levels: 4, collisionMaps: []} as unknown as Parameters<SceneBuilder['decodeLocs']>[0];
// Three independent cache roots at 10,10: shapes 10,22,0.
const data = new Int8Array([101,130,139,40,0,1,130,139,88,0,1,130,139,0,0,0]);
const decode = () => {
    builder.clearLocOverrides();
    for (const [key, value] of host.locOverrides) {
        const [x,y,plane,id] = key.split(',').map(Number);
        builder.setLocOverride(x,y,plane,id,value.newId,value.newRotation,undefined,undefined,
            value.seqId,value.seqRandomStart,value.matchType,value.matchRotation);
    }
    rendered.length = 0;
    builder.decodeLocs(scene,data,0,0,LocLoadType.NO_MODELS);
    return [...rendered];
};
assert.deepEqual(decode(),[100,101,102]);
host.locOverrides.set('10,10,0,100',{newId:110});
onLocAddChange(host,200,{x:10,y:10},0,10,0);
onLocAddChange(host,201,{x:10,y:10},0,22,0);
assert.deepEqual(decode(),[102],'both shape masks suppress their cache roots, including exact replacements');
assert.equal(host.addedLocs.size,2,'final replacement geometry retains both independent shapes');
onLocDel(host,{x:10,y:10},0,10,0);
assert.deepEqual(decode(),[102],'deleting one replacement retains its removal mask and the other shape mask');
assert.equal(host.addedLocs.size,1);
assert.equal(host.addedLocs.get('10,10,0,22')?.locId,201);
onZoneReset(host,1,1,0);
assert.deepEqual(decode(),[100,101,102],'zone reset restores all authored shapes');
assert.equal(host.addedLocs.size,0);
// Legacy typed wildcard input is normalized by the scene builder too.
builder.setLocOverride(10,10,0,-1,0,undefined,undefined,undefined,undefined,undefined,10);
builder.setLocOverride(10,10,0,-1,0,undefined,undefined,undefined,undefined,undefined,22);
rendered.length=0;
builder.decodeLocs(scene,data,0,0,LocLoadType.NO_MODELS);
assert.deepEqual(rendered,[102]);
console.log('Independent shape masks survive add/delete and suppress exact lower-layer overrides');

// Shape-changing replay removes the old layer before adding the new one.
onZoneReset(host,1,1,0);
onLocDel(host,{x:10,y:10},0,10,0);
onLocAddChange(host,250,{x:10,y:10},0,22,1);
assert.deepEqual(decode(),[102],'source and destination cache layers are both masked');
assert.equal(host.addedLocs.get('10,10,0,22')?.locId,250);
onZoneReset(host,1,1,0);
assert.deepEqual(decode(),[100,101,102],'clearing a reshape restores both baseline layers');
