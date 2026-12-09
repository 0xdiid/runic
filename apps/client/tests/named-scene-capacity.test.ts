// @test-environment: unit
import assert from 'node:assert/strict';
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';
import { Scene } from '../rs/scene/Scene';
import { MinimapImageRenderer } from '../rs/map/MinimapImageRenderer';
import { Model } from '../rs/model/Model';
import { getSceneLocs } from '../render/loc/SceneLocs';
import { collectTileLocPickEntries } from '../render/loader/LocPickingMetadata';

// Exercise the actual authored-spawn projection and addLoc implementation.
for (const mode of ['overworld', 'instance'] as const) {
    const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
        locOverrides: new Map(), locSpawns: new Map(),
        locTypeLoader: {load: () => ({sizeX: 1, sizeY: 1, seqId: -1, isInteractive: 1,
            clipType: 0, contourGroundType: 0, decorDisplacement: 16})},
        getTerrainData: () => undefined, loadEmptyTerrain() {}, getLocData: () => undefined,
        loadInstanceRegionArchives: () => new Map(), clearTerrainChunk() {},
        applyTerrainOverrides() {}, addTileModels() {}, setFloorCollision() {},
    });
    const sources = [0,4,22].flatMap(shape => [0,1].map(i => ({shape, key: `${shape}:${i}`})))
        .concat(Array.from({length: 7}, (_,i) => ({shape: 10, key: `ordinary:${i}`})));
    const build = (active = sources, bridge = false): Scene => {
        builder.clearLocSpawns();
        for (const {shape,key} of active) builder.setLocSpawn(20,20,1,100,shape,0,key);
        const scene = mode === 'instance'
            ? builder.buildInstanceScene([],0,0,32,32,false,LocLoadType.NO_MODELS)
            : builder.buildScene(0,0,32,32,false,LocLoadType.NO_MODELS);
        // Cache slots retain last-write behavior without consuming named slots.
        for (const shape of [0,4,22]) for (const id of [101,102]) {
            builder.addLoc(scene,1,20,20,id,shape,0,undefined,LocLoadType.NO_MODELS);
        }
        if (bridge) {
            scene.tileRenderFlags[1][20][20] = 2;
            scene.applyBridgeLinks();
        }
        return scene;
    };
    const check = (scene: Scene, expected: typeof sources, bridge: boolean) => {
        const tile = scene.tiles[bridge ? 0 : 1][20][20];
        const entries = collectTileLocPickEntries(tile,20,20);
        assert.deepEqual(entries.filter(e=>e.sourceKey !== undefined).map(e=>e.sourceKey).sort(),
            expected.map(e=>e.key).sort(), `${mode}: all named contributors reach worker metadata`);
        assert.deepEqual(entries.filter(e=>e.sourceKey === undefined).map(e=>e.id),[102,102,102]);
        const rendered = getSceneLocs(builder.locTypeLoader,scene,0,1,32);
        assert.equal(rendered.locEntities.length, expected.length + 3,
            `${mode}: dynamic render extraction preserves every contributor exactly once`);
        if (bridge) {
            assert.deepEqual(collectTileLocPickEntries(scene.bridgeReplicas[1][20][20],20,20),entries);
        }
        // Static lighting/model extraction uses the same contributors.
        for (const loc of [...tile.walls(),...tile.wallDecorations()]) {
            (loc as unknown as {entity0: Model}).entity0 = new Model();
        }
        for (const loc of [...tile.floorDecorations(),...tile.locs]) loc.entity = new Model();
        assert.equal(getSceneLocs(builder.locTypeLoader,scene,0,1,32).locs.length,expected.length+3);
    };
    const replaced = build();
    for (const shape of [0,4,22]) {
        builder.addLoc(replaced,1,20,20,103,shape,0,undefined,LocLoadType.NO_MODELS,undefined,undefined,`${shape}:0`);
    }
    const replacedEntries=collectTileLocPickEntries(replaced.tiles[1][20][20],20,20);
    assert.equal(replacedEntries.length,sources.length+3,'upserting named slots does not append duplicates');
    for (const shape of [0,4,22]) {
        assert.equal(replacedEntries.find(e=>e.sourceKey===`${shape}:0`)?.id,103);
        assert.equal(replacedEntries.find(e=>e.sourceKey===`${shape}:1`)?.id,100);
    }
    for (const bridge of [false,true]) {
        check(build(sources,bridge),sources,bridge);
        const remaining = sources.filter(s=>!['0:0','4:0','22:0','ordinary:0'].includes(s.key));
        check(build(remaining,bridge),remaining,bridge);
        check(build(sources,bridge),sources,bridge);
    }
}
// Identical wall IDs with different rotations must both reach minimap rasterization.
const minimapScene = new Scene(4,8,8);
const minimapBuilder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
    locOverrides: new Map(),
    locTypeLoader: {load: () => ({sizeX:1,sizeY:1,seqId:-1,isInteractive:1,clipType:0,mapSceneId:-1})},
});
for (const rotation of [0,1]) minimapBuilder.addLoc(minimapScene,0,3,3,100,0,rotation,undefined,LocLoadType.NO_MODELS,undefined,undefined,`wall:${rotation}`);
const minimap: MinimapImageRenderer = Object.assign(Object.create(MinimapImageRenderer.prototype), {
    locTypeLoader:minimapBuilder.locTypeLoader,mapScenes:[],
});
const pixels = new Int32Array(32*32);
minimap.drawLoc(minimapScene,pixels,32,0,3,3,1,2);
const base=3*4+(8-1-3)*32*4;
assert.equal(pixels[base+32*3],2,'first named wall draws its left edge');
assert.equal(pixels[base+3],2,'second named wall draws its top edge');
console.log('Independent named scene contributors survive projection, cache writes, bridges, removal and rebuild');
