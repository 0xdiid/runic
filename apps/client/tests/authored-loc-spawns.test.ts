// @test-environment: unit
import assert from 'node:assert/strict';
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';

for (const mode of ['empty-overworld', 'multi-archive-overworld', 'instance'] as const) {
    const sources: Array<string | undefined> = [];
    const placed: Array<{id: number; x: number; y: number; shape: number}> = [];
    const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
        locOverrides: new Map(), locSpawns: new Map(),
        getTerrainData: () => undefined, loadEmptyTerrain() {},
        getLocData: () => mode === 'multi-archive-overworld' ? new Int8Array([0]) : undefined,
        loadInstanceRegionArchives: () => new Map(), clearTerrainChunk() {},
        applyTerrainOverrides() {}, addTileModels() {}, setFloorCollision() {},
        addLoc(_scene: unknown, _level: number, x: number, y: number, id: number, shape: number, _rotation: number, _collision: unknown, _load: unknown, _seq: unknown, _random: unknown, sourceKey?: string) {
            sources.push(sourceKey);
            placed.push({id, x, y, shape});
        },
    });
    const build = () => {
        placed.length = 0;
        sources.length = 0;
        if (mode === 'instance') builder.buildInstanceScene([], 0, 0, 104, 104, false, LocLoadType.NO_MODELS);
        else builder.buildScene(0, 0, 104, 104, false, LocLoadType.NO_MODELS);
        return placed.map(p => ({...p}));
    };
    builder.setLocSpawn(20, 20, 0, 100, 10, 0);
    builder.setLocSpawn(20, 20, 0, 101, 22, 0);
    assert.deepEqual(build(), [{id: 100, x: 20, y: 20, shape: 10}, {id: 101, x: 20, y: 20, shape: 22}],
        `${mode}: authored spawns appear exactly once regardless of archive count`);
    builder.setLocOverride(20, 20, 0, -1, 0, undefined, undefined, undefined, undefined, undefined, 10);
    assert.deepEqual(build(), [{id: 101, x: 20, y: 20, shape: 22}], 'runtime shape mask suppresses only its authored layer');
    builder.clearLocOverrides();
    builder.setLocOverride(20, 20, 0, 100, 102, 1, 30, 30);
    assert.deepEqual(build(), [{id: 102, x: 30, y: 30, shape: 10}, {id: 101, x: 20, y: 20, shape: 22}]);
    builder.setLocOverride(30, 30, 0, -1, 0, undefined, undefined, undefined, undefined, undefined, 10);
    assert.deepEqual(build(), [{id: 101, x: 20, y: 20, shape: 22}], 'moved authored spawns honor destination masks');
    builder.clearLocOverrides();
    assert.equal(build().length, 2, 'reset restores authored spawns');
    builder.clearLocSpawns();
    assert.deepEqual(build(), [], 'cleared declarations leave no stale geometry');
    builder.setLocSpawn(20,20,0,100,10,0,'one');
    builder.setLocSpawn(20,20,0,100,10,0,'two');
    assert.equal(build().length,2,'identical geometry retains independent named roots');
    assert.deepEqual(sources,['one','two'],'scene insertion retains names independently of geometry');
    builder.setLocSpawn(20,20,0,100,10,0,'one');
    assert.equal(build().length,2,'replaying one declaration does not duplicate it');
    builder.setLocOverride(20,20,0,-1,0,undefined,undefined,undefined,undefined,undefined,10);
    builder.setLocSpawn(20,20,0,100,10,0,'three');
    assert.equal(build().length,0,'shape mask also hides named additions replayed after the mask');
    builder.clearLocOverrides();
    assert.equal(build().length,3,'retiring the mask restores every independent named addition');

}
console.log('Authored spawns are projected once per overworld/instance scene and respect runtime overlays');
