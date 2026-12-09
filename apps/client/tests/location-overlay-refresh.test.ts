// @test-environment: unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Run the actual renderer state updates without constructing WebGL/browser services.
function implementation(path: string, name: string) {
    const url = new URL(path, import.meta.url);
    const source = ts.createSourceFile(url.pathname, readFileSync(url, 'utf8'), ts.ScriptTarget.Latest, true);
    const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert(declaration);
    const code = ts.transpileModule(declaration.getText(source).replace(/^export /, ''),
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function('isDoorLocType', `${code}; return ${name};`)(() => false);
}
const add = implementation('../render/render/locs.ts', 'onLocAddChange');
const reset = implementation('../render/render/locs2.ts', 'onZoneReset');
for (const instanceActive of [false, true]) {
    const key = '3224,3220,0,10';
    const mask = '3224,3220,0,-12';
    const authored = '3225,3220,0,9000';
    let rebuilds = 0;
    const host = {
        instanceActive, addedLocs: new Map(), locOverrides: new Map(), locSpawns: new Map(),
        gamemodeWorldLocOverrideKeys: new Set([authored]), gamemodeWorldLocSpawnKeys: new Set(['3226,3220,0']),
        osrsClient: { locTypeLoader: { load: () => ({}) } },
        scheduleInstanceLocRebuild() { rebuilds++; }, scheduleLocGeometryUpdate() { rebuilds++; },
    };
    host.locOverrides.set(authored, { newId: 9001 });
    host.locSpawns.set('3226,3220,0', { id: 9002 });
    const replay = (...ids: number[]) => {
        reset(host, 403, 402, 0);
        for (const id of ids) add(host, id, { x: 3224, y: 3220 }, 0, 10, 0);
    };
    replay(8701, 8702);
    assert.equal(host.addedLocs.get(key).locId, 8702);
    replay(8703, 8702);
    assert.equal(host.addedLocs.get(key).locId, 8702, 'shared update retains private top layer');
    replay(8703);
    assert.equal(host.addedLocs.get(key).locId, 8703, 'private clear/expiry restores shared replacement');
    replay(8705);
    assert.equal(host.addedLocs.get(key).locId, 8705, 'shared clear preserves remaining private layer');
    replay();
    assert.equal(host.addedLocs.has(key), false);
    assert.equal(host.locOverrides.has(mask), false, 'last clear exposes cache baseline instead of adding a synthetic original');
    assert.deepEqual(host.locOverrides.get(authored), { newId: 9001 });
    assert.deepEqual(host.locSpawns.get('3226,3220,0'), { id: 9002 });
    assert.ok(rebuilds > 0, 'both overworld and instance changes invalidate rendered geometry');
}
console.log('Scoped zone refreshes preserve private precedence and restore the base scene');

// A moved override may be keyed in another map square. Resetting either end
// clears it and rebuilds both squares, including when it has just reverted.
for (const instanceActive of [false, true]) {
    for (const zoneX of [403, 412]) {
        const maps: string[] = [];
        let instances = 0;
        const movedKey = '3224,3220,0,9200';
        const unrelated = '3400,3220,0,9205';
        const host = {
            instanceActive, addedLocs: new Map(), locSpawns: new Map(),
            locOverrides: new Map([
                [movedKey, {newId: 9201, moveToX: 3300, moveToY: 3220}],
                [unrelated, {newId: 9206, moveToX: 3401, moveToY: 3220}],
            ]),
            gamemodeWorldLocOverrideKeys: new Set<string>(), gamemodeWorldLocSpawnKeys: new Set<string>(),
            scheduleInstanceLocRebuild() { instances++; },
            scheduleLocGeometryUpdate(x: number, y: number) { maps.push(`${x},${y}`); },
        };
        reset(host, zoneX, 402, 0);
        assert.equal(host.locOverrides.has(movedKey), false, 'either endpoint reset clears the move');
        assert.equal(host.locOverrides.has(unrelated), true);
        if (instanceActive) assert.equal(instances, 1);
        else assert.deepEqual(new Set(maps), new Set(['50,50', '51,50']));
    }
}
console.log('Moved overrides reset both endpoints and rebuild both map squares');
