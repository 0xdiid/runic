// @test-environment: unit
import assert from 'node:assert/strict';
import { onLocAddChange, onLocChange, getExtraLocsForMap } from '../render/render/locs';
import { onLocDel, onZoneReset } from '../render/render/locs2';
for (const instanceActive of [false, true]) {
    let rebuilds = 0;
    const host = {
        instanceActive, addedLocs: new Map(), locOverrides: new Map(), locSpawns: new Map(),
        gamemodeWorldLocOverrideKeys: new Set(), gamemodeWorldLocSpawnKeys: new Set(),
        pendingLocUpdates: new Set(), pendingDoorLocUpdates: new Set(), pendingLocGeometryUpdates: new Set(),
        osrsClient: {locTypeLoader: {load: () => ({})}},
        scheduleLocReload() {}, scheduleLocGeometryUpdate() {},
        scheduleInstanceLocRebuild() { rebuilds++; },
    } as unknown as Parameters<typeof onLocChange>[0];
    const at = {x: 3224, y: 3220};
    onLocAddChange(host, 100, at, 0, 10, 3);
    onLocAddChange(host, 200, at, 0, 22, 0);
    rebuilds = 0;
    onLocChange(host, 100, 101, at, 0);
    assert.equal(host.addedLocs.get('3224,3220,0,10')?.locId, 101);
    assert.equal(host.addedLocs.get('3224,3220,0,10')?.rotation, 3);
    assert.equal(host.addedLocs.get('3224,3220,0,22')?.locId, 200);
    assert.equal(host.locOverrides.has('3224,3220,0,100'), false, 'no unused cache root is created');
    if (instanceActive) assert.equal(rebuilds, 1);
    assert.deepEqual(getExtraLocsForMap(host,50,50)?.map(loc=>loc.id).sort(), [101,200]);
    const destination = {x:3300,y:3220};
    onLocChange(host,101,102,at,0,{newTile:destination,newRotation:1});
    assert.equal(host.addedLocs.has('3224,3220,0,10'),false);
    assert.equal(host.addedLocs.get('3300,3220,0,10')?.rotation,1);
    assert.equal(host.locOverrides.get('3224,3220,0,-12')?.newId,0,'source baseline stays suppressed');
    assert.equal(host.locOverrides.get('3300,3220,0,-12')?.newId,0,'destination baseline is masked');
    assert.deepEqual(getExtraLocsForMap(host,51,50)?.map(loc=>loc.id),[102]);
    onLocChange(host,102,0,destination,0);
    assert.equal(host.addedLocs.has('3300,3220,0,10'),false);
    assert.equal(host.addedLocs.get('3224,3220,0,22')?.locId,200);
    // Canonical reset/replay restores the surviving lower shared layer.
    onZoneReset(host,403,402,0);
    onZoneReset(host,412,402,0);
    onLocAddChange(host,100,at,0,10,3);
    assert.deepEqual(getExtraLocsForMap(host,50,50)?.map(loc=>loc.id),[100]);
    assert.equal(host.locOverrides.has('3300,3220,0,-12'),false);
}
console.log('Exact changes compose onto added layers without losing independent shapes or base masks');

// A bound private depletion is replayed as the final private declaration after
// reset. Cache edits retain their original root; hidden spawns emit no packet.
for (const instanceActive of [false, true]) {
    for (const source of ['shape', 'spawn', 'cache'] as const) {
        for (const hide of [false, true]) {
            const host = {
                instanceActive, addedLocs: new Map(), locOverrides: new Map(), locSpawns: new Map(),
                gamemodeWorldLocOverrideKeys: new Set(), gamemodeWorldLocSpawnKeys: new Set(),
                pendingLocUpdates: new Set(), pendingDoorLocUpdates: new Set(), pendingLocGeometryUpdates: new Set(),
                osrsClient: {locTypeLoader: {load: () => ({})}},
                getLocIdsAtTileAllLevels: () => [],
                scheduleLocReload() {}, scheduleLocGeometryUpdate() {}, scheduleInstanceLocRebuild() {},
            } as unknown as Parameters<typeof onLocChange>[0];
            const at = {x: 3252, y: 3252};
            const root = source === 'cache' ? 9700 : 0;
            const replay = (id: number) => {
                onZoneReset(host, 406, 406, 0);
                if (source === 'shape') {
                    if (id === 0) onLocDel(host, at, 0, 10, 0);
                    else onLocAddChange(host, id, at, 0, 10, 0);
                } else if (root !== 0 || id !== 0) {
                    onLocChange(host, root, id, at, 0, {newShape: 10, newRotation: 0});
                }
            };
            replay(9705);
            for (let reconnect = 0; reconnect < 2; reconnect++) {
                replay(hide ? 0 : 9703);
                if (source === 'cache') {
                    assert.equal(host.locOverrides.get('3252,3252,0,9700')?.newId, hide ? 0 : 9703);
                } else if (source === 'spawn') {
                    assert.deepEqual([...host.locSpawns.values()].map(loc => loc.id), hide ? [] : [9703]);
                } else {
                    assert.deepEqual(getExtraLocsForMap(host, 50, 50)?.map(loc => loc.id) ?? [], hide ? [] : [9703]);
                }
                assert.equal([...host.addedLocs.values()].some(loc => loc.locId === 9705), false);
            }
            replay(9705);
            if (source === 'cache') assert.equal(host.locOverrides.get('3252,3252,0,9700')?.newId, 9705);
            else if (source === 'spawn') assert.deepEqual([...host.locSpawns.values()].map(loc => loc.id), [9705]);
            else assert.deepEqual(getExtraLocsForMap(host, 50, 50)?.map(loc => loc.id), [9705]);
        }
    }
}
