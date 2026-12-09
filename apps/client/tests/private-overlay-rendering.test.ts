// @test-environment: unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { onLocAddChange, onLocChange, getExtraLocsForMap } from '../render/render/locs';
import { onLocDel, onZoneReset } from '../render/render/locs2';
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';
import { collectTileLocPickEntries } from '../render/loader/LocPickingMetadata';
import { CollisionFlagBits as F } from '@runic/kit/CollisionFlag';

// Execute production worker projection and extra injection. Only archive loading
// and model loading are stubbed; geometry, picking and collision are real.
const loader = readFileSync(new URL('../render/loader/SdMapDataLoader.ts', import.meta.url), 'utf8');
const start = loader.indexOf('        // Apply loc overrides to scene builder');
const end = loader.indexOf('        if (terrainOverrides', start);
const extraStart = loader.indexOf('        // Inject extra locs');
const extraEnd = loader.indexOf('        console.timeEnd', extraStart);
assert(start >= 0 && end > start && extraStart >= 0 && extraEnd > extraStart);
const compile = (args: string[], text: string) => new Function(...args,
    ts.transpileModule(text, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText);
const project = compile(['state', 'locOverrides', 'locSpawns', 'baseX', 'baseY', 'mapX', 'mapY'], loader.slice(start, end));
const extras = compile(['state', 'extraLocsInput', 'baseX', 'baseY', 'scene', 'locLoadType'], loader.slice(extraStart, extraEnd));
const at = {x: 3252, y: 3252};
for (const instanceActive of [false, true]) for (const source of ['shape', 'spawn', 'cache']) {
    const definitions = new Map([9700, 9705, 9703].map(id => [id, {
        id, sizeX: id === 9705 ? 3 : 1, sizeY: 1, clipType: id === 9703 ? 0 : 2,
        blocksProjectile: true, seqId: -1, seqRandomStart: false, isInteractive: 1,
        contourGroundType: 0, decorDisplacement: 16,
    }]));
    const locTypeLoader = {load: (id: number) => definitions.get(id)!};
    const host = {
        instanceActive, osrsClient: {locTypeLoader},
        locSpawns: new Map(), locOverrides: new Map(), addedLocs: new Map(),
        gamemodeWorldLocSpawnKeys: new Set(), gamemodeWorldLocOverrideKeys: new Set(),
        pendingLocUpdates: new Set(), pendingDoorLocUpdates: new Set(), pendingLocGeometryUpdates: new Set(),
        getLocIdsAtTileAllLevels: () => [], scheduleLocGeometryUpdate() {}, scheduleInstanceLocRebuild() {}, scheduleLocReload() {},
    } as unknown as Parameters<typeof onLocChange>[0];
    const smart = (value: number) => value < 128 ? [value] : [(32768 + value) >> 8, (32768 + value) & 255];
    const loc = new Int8Array(source === 'spawn' ? [0] : [...smart(9701), ...smart((52 << 6) + 52 + 1), 40, 0, 0]);
    const template = [Array.from({length: 8}, () => Array<number>(8).fill(-1))];
    template[0][6][6] = (6 << 14) | (6 << 3);
    const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
        locOverrides: new Map(), locSpawns: new Map(), locTypeLoader,
        newTerrainFormat: true,
        getTerrainData: () => undefined, loadEmptyTerrain() {},
        getLocData: (x: number, y: number) => x === 50 && y === 50 ? loc : undefined,
        loadInstanceRegionArchives: () => new Map([[0, {terrain: new Int8Array(4 * 64 * 64 * 2), loc}]]), clearTerrainChunk() {},
        applyTerrainOverrides() {}, addTileModels() {}, setFloorCollision() {},
    });
    for (const selected of [9705, 9703, 0, 9703, 9705]) {
        for (const shape of [10, 22]) {
            onZoneReset(host, at.x >> 3, at.y >> 3, 0);
            const activeShape = selected === 9703 ? shape : 10;
            if (source === 'shape') {
                if (selected === 0 || activeShape !== 10) onLocDel(host, at, 0, 10, 0);
                if (selected !== 0) onLocAddChange(host, selected, at, 0, activeShape, 0);
            } else if (source === 'cache' || selected !== 0) {
                onLocChange(host, source === 'cache' ? 9700 : 0, selected, at, 0,
                    {newShape: activeShape, newRotation: 0});
            }
            project({sceneBuilder: builder}, host.locOverrides, host.locSpawns, 3200, 3200, 50, 50);
            const scene = instanceActive
                ? builder.buildInstanceScene(template, 3200, 3200, 64, 64, false, LocLoadType.NO_MODELS)
                : builder.buildScene(3200, 3200, 64, 64, false, LocLoadType.NO_MODELS);
            extras({sceneBuilder: builder}, getExtraLocsForMap(host, 50, 50), 3200, 3200, scene, LocLoadType.NO_MODELS);
            const entries = collectTileLocPickEntries(scene.tiles[0][52][52], 52, 52,
                key => builder.getLocInteractionSourceKey(key));
            assert.deepEqual(entries.map(e => e.id), selected === 0 ? [] : [selected],
                `${instanceActive}/${source}/${selected}/${shape}: exactly the effective source is pickable`);
            assert(entries.every(e => e.sourceKey === undefined), 'private unnamed sources retain unnamed intents');
            for (let x = 52; x <= 54; x++) {
                const mask = F.OBJECT | F.OBJECT_PROJECTILE_BLOCKER;
                assert.equal(scene.collisionMaps[0].getFlag(x, 52) & mask, selected === 9705 ? mask : 0,
                    `${instanceActive}/${source}/${selected}/${shape}: full footprint collision at ${x}`);
            }
        }
    }
}
console.log('Private overlay packets preserve worker geometry, picking and full-footprint collision across rebuilds');
