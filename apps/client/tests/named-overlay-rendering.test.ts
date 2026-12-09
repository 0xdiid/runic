// @test-environment: unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { onLocChange } from '../render/render/locs';
import { onZoneReset } from '../render/render/locs2';
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';
import { getSceneLocs } from '../render/loc/SceneLocs';
import { collectTileLocPickEntries } from '../render/loader/LocPickingMetadata';
import { CollisionFlagBits as F } from '@runic/kit/CollisionFlag';

import { decodeUpstream, type Intent } from '@runic/protocol/wire';
import { decodeWith } from '@runic/protocol/wireRuntime';
import { ClientState } from '../game/ClientState';
import { MenuTargetType } from '../rs/MenuEntry';
import { worldEntriesToSimple } from '../ui/menu/MenuBridge';
import { MenuState } from '../ui/menu/MenuState';
import { flushIntents, resetIntents } from '../network/serverConnection/intents';
import { state } from '../network/serverConnection/state';

// Execute the actual worker projection, including its coordinate conversion and
// renderer storage keys, rather than reconstructing an equivalent test projection.
const loader = readFileSync(new URL('../render/loader/SdMapDataLoader.ts', import.meta.url), 'utf8');
const start = loader.indexOf('        // Apply loc spawns');
const end = loader.indexOf('        if (terrainOverrides', start);
assert(start >= 0 && end > start);
const project = new Function('state', 'locSpawns', 'baseX', 'baseY',
    ts.transpileModule(loader.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText);
const at = { x: 3224, y: 3220 };
const source = 'garden:🍄,one';
const stages = [
    { name: 'base', overlays: [], selected: 100 },
    { name: 'replacement', overlays: [102], selected: 102 },
    { name: 'hide', overlays: [0], selected: 0 },
    { name: 'restore', overlays: [], selected: 100 },
    { name: 'private replacement over shared hide', overlays: [0, 102], selected: 102 },
    { name: 'private hide over shared replacement', overlays: [102, 0], selected: 0 },
];
const sent: Intent[] = [];
const previousSocket = state.socket;
state.socket = { readyState: WebSocket.OPEN, send(bytes: Uint8Array) {
    const packet = decodeWith(decodeUpstream, bytes);
    assert.equal(packet.type, 'envelope');
    if (packet.type === 'envelope') sent.push(...packet.payload.intents);
} } as unknown as WebSocket;
try {
ClientState.baseX = 3200; ClientState.baseY = 3200;
ClientState.isItemSelected = 0; ClientState.isSpellSelected = false;
for (const instanceActive of [false, true]) for (const rotation of [0, 1]) {
    const definitions = new Map([100, 101, 102, 103, 104].map(id => [id, {
        id, sizeX: id === 100 ? 3 : 1, sizeY: 1, clipType: id === 102 || id === 104 ? 0 : 2,
        blocksProjectile: true, seqId: -1, seqRandomStart: false, isInteractive: 1,
        contourGroundType: 0, decorDisplacement: 16,
    }]));
    const locTypeLoader = { load: (id: number) => definitions.get(id)! };
    const host = {
        instanceActive, instanceBaseX: 3200, instanceBaseY: 3200, instanceNeedsRebuild: false,
        osrsClient: { locTypeLoader }, locSpawns: new Map(), locOverrides: new Map(), addedLocs: new Map(),
        gamemodeWorldLocSpawnKeys: new Set(), gamemodeWorldLocOverrideKeys: new Set(),
        pendingLocUpdates: new Set(), pendingDoorLocUpdates: new Set(), pendingLocGeometryUpdates: new Set(),
        getLocIdsAtTileAllLevels: () => [], scheduleLocGeometryUpdate() {}, scheduleInstanceLocRebuild() {}, scheduleLocReload() {},
    } as unknown as Parameters<typeof onLocChange>[0];
    const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
        locOverrides: new Map(), locSpawns: new Map(), locTypeLoader,
        getTerrainData: () => undefined, loadEmptyTerrain() {}, getLocData: () => undefined,
        loadInstanceRegionArchives: () => new Map(), clearTerrainChunk() {},
        applyTerrainOverrides() {}, addTileModels() {}, setFloorCollision() {},
    });
    for (const stage of stages) {
        onZoneReset(host, at.x >> 3, at.y >> 3, 0);
        // Canonical replay emits bases first, then shared and personal overlays.
        onLocChange(host, 0, 100, at, 0, { sourceKey: source, newShape: 10, newRotation: rotation });
        onLocChange(host, 0, 101, at, 0, { sourceKey: 'sibling', newShape: 10, newRotation: 0 });
        for (const id of stage.overlays) onLocChange(host, 0, id, at, 0, { sourceKey: source, newShape: 10, newRotation: rotation });
        onLocChange(host, 0, 104, at, 0, { newShape: 22, newRotation: 0 });
        project({ sceneBuilder: builder }, host.locSpawns, 3200, 3200);
        builder.clearLocOverrides();
        if (stage.selected) builder.setLocOverride(24, 20, 0, -1, stage.selected,
            undefined, undefined, undefined, 123, false, 10, rotation, source, 100);
        const scene = instanceActive
            ? builder.buildInstanceScene([], 3200, 3200, 64, 64, false, LocLoadType.NO_MODELS)
            : builder.buildScene(3200, 3200, 64, 64, false, LocLoadType.NO_MODELS);
        // A co-anchored cache contributor is independent of both named sources.
        builder.addLoc(scene, 0, 24, 20, 103, 10, 0, scene.collisionMaps[0], LocLoadType.NO_MODELS);
        const entries = collectTileLocPickEntries(scene.tiles[0][24][20], 24, 20, key => builder.getLocInteractionSourceKey(key));
        const expected = stage.selected ? [stage.selected, 101, 103, 104] : [101, 103, 104];
        assert.deepEqual(entries.map(entry => entry.id).sort(), expected.sort(), `${stage.name}: picking retains exactly the final sources`);
        assert.equal(entries.find(entry => entry.id === 101)?.sourceKey, 'sibling');
        if (stage.selected) {
            assert.equal(entries.find(entry => entry.id === stage.selected)?.sourceKey, source);
        }
        assert.equal(entries.find(entry => entry.id === 104)?.sourceKey, undefined,
            'unnamed spawns must not send synthetic renderer slots as authored names');
        const entities = getSceneLocs(builder.locTypeLoader, scene, 0, 0, 32).locEntities;
        if (stage.selected) assert.equal(entities.find(loc => loc.entity.id === stage.selected)?.entity.seqId, 123,
            'authored animation names must resolve through renderer slot aliases');
        assert.equal(entities.find(loc => loc.entity.id === 101)?.entity.seqId, -1, 'sibling does not borrow animation');
        resetIntents(); sent.length = 0;
        const menu = new MenuState();
        const rows = worldEntriesToSimple(entries.map(entry => ({ option: 'Open', targetType: MenuTargetType.LOC,
            targetId: entry.id, targetName: 'Source', targetLevel: -1, actionIndex: 0,
            mapX: 24, mapY: 20, sourceKey: entry.sourceKey })), { menuState: menu });
        for (const row of rows) menu.invoke(row.menuStateIndex!);
        flushIntents();
        assert.deepEqual(sent.map(intent => {
            assert(intent.kind === 'op' && intent.target.kind === 'loc');
            return [intent.target.id, intent.target.sourceKey];
        }), rows.map(row => [row.targetId, row.sourceKey]), 'scene picks reach binary intents without storage keys');
        assert.equal(entities.length, expected.length,
            `${stage.name}: actual render extraction preserves contributors without duplicates`);
        for (let x = 23; x <= 27; x++) for (let y = 19; y <= 23; y++) {
            const anchor = x === 24 && y === 20;
            const footprint = stage.selected === 100 && (rotation === 0
                ? y === 20 && x >= 24 && x <= 26 : x === 24 && y >= 20 && y <= 22);
            const mask = F.OBJECT | F.OBJECT_PROJECTILE_BLOCKER;
            assert.equal(scene.collisionMaps[0].getFlag(x, y) & mask, anchor || footprint ? mask : 0,
                `${stage.name}: instance=${instanceActive}, rotation=${rotation}, tile=${x},${y}`);
        }
    }
}
} finally { resetIntents(); state.socket = previousSocket; }
console.log('Named overlay replay preserves rendering, picking and collision through hides, replacements and rebuilds');
