// @test-environment: unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// #46: added locs (LOC_ADD_CHANGE) from one instance must not render in the next scene.
// Runs the renderer's own functions on a plain host, without WebGL or browser services.
function implementation(path: string, name: string, deps: Record<string, unknown> = {}) {
    const url = new URL(path, import.meta.url);
    const source = ts.createSourceFile(url.pathname, readFileSync(url, 'utf8'), ts.ScriptTarget.Latest, true);
    const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert(declaration, name);
    const code = ts.transpileModule(declaration.getText(source).replace(/^export /, ''),
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function(...Object.keys(deps), `${code}; return ${name};`)(...Object.values(deps));
}
const add = implementation('../render/render/locs.ts', 'onLocAddChange', { isDoorLocType: () => false });
const dropSceneLocs = implementation('../render/render/instance.ts', 'dropSceneLocs');
const deps = { dropSceneLocs, Scene: { MAP_SQUARE_SIZE: 64 } };
const loadInstanceScene = implementation('../render/render/instance.ts', 'loadInstanceScene', deps);
const clearInstance = implementation('../render/render/instance.ts', 'clearInstance', deps);

const authored = '3250,3250,0,-12';
const host = {
    instanceActive: false, instanceTemplateChunks: null as unknown, instanceRegionX: 0, instanceRegionY: 0,
    instanceLocRebuildTimer: null, addedLocs: new Map(), locOverrides: new Map(), locSpawns: new Map(),
    gamemodeWorldLocOverrideKeys: new Set([authored]), gamemodeWorldLocSpawnKeys: new Set(),
    osrsClient: { loadedCache: true, locTypeLoader: { load: () => ({}) } },
    mapManager: { clearMaps() {} },
    builds: [] as unknown[],
    async doInstanceSceneBuild(...args: unknown[]) { this.builds.push([...args, [...this.addedLocs.keys()]]); },
    getInstanceExtraLocs() { return undefined; },
    scheduleInstanceLocRebuild() {}, scheduleLocGeometryUpdate() {}, scheduleLocReload() {},
    pendingLocGeometryUpdates: new Set(), pendingLocUpdates: new Set(), pendingDoorLocUpdates: new Set(),
};
host.locOverrides.set(authored, { newId: 0, matchType: 10 });
const template = [[[0]]];

// The rebuild drops synchronously, before the frame's later loc messages are handled.
// Instance A: the rebuild, then its locs.
void loadInstanceScene(host, template, 406, 406);
add(host, 9001, { x: 3249, y: 3250 }, 0, 10, 0);
add(host, 9002, { x: 3250, y: 3250 }, 0, 10, 0);
assert.deepEqual([...host.addedLocs.keys()], ['3249,3250,0,10', '3250,3250,0,10']);
assert.ok(host.locOverrides.has('3249,3250,0,-12'), 'an added loc masks the base loc');

// Transfer to instance B of the same square: A's locs and masks go before B's arrive.
void loadInstanceScene(host, template, 406, 406);
assert.equal(host.addedLocs.size, 0, "the previous instance's added locs are dropped on transfer");
assert.equal(host.locOverrides.has('3249,3250,0,-12'), false, "and the masks they set");
assert.ok(host.locOverrides.has(authored), 'gamemode world overrides stay');
assert.deepEqual((host.builds.at(-1) as unknown[]).at(-1), [], 'the new scene builds without them');
add(host, 9003, { x: 3260, y: 3250 }, 0, 10, 0);
assert.deepEqual([...host.addedLocs.keys()], ['3260,3250,0,10']);

// Back to the world: the instance's locs go too (the server replays the world's zones).
clearInstance(host);
assert.equal(host.addedLocs.size, 0);
assert.equal(host.instanceActive, false);
console.log('Instance transfers drop the previous scene\'s added locs');
