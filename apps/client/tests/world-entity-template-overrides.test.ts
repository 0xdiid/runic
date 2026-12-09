// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { SceneBuilder, LocLoadType } from "../rs/scene/SceneBuilder";
import { Scene } from "../rs/scene/Scene";
import { LocEntity } from "../rs/scene/entity/LocEntity";
import { collectTileLocPickEntries } from "../render/loader/LocPickingMetadata";
import { getMapSquareId } from "../rs/map/MapFileIndex";
import { CollisionFlagBits as F } from "@runic/kit/CollisionFlag";
import type { WorldLocChange } from "@runic/protocol/wire";

// Real entity translation, worker override installation, cache decoding and
// collision construction. Stub only IO, terrain meshes and the final upload.
const source = ts.createSourceFile("worldEntity.ts", readFileSync(new URL("../render/render/worldEntity.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const names = ["loadWorldEntityScene", "clearWorldEntityLocAnimations"];
const code = source.statements.filter(n => ts.isFunctionDeclaration(n) && names.includes(n.name?.text ?? ""))
    .map(n => n.getText(source).replace(/export (async )?function/, "$1function")).join("\n");
const load = new Function("getMapSquareId", "Scene", "console", ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + ";return loadWorldEntityScene;")(
    getMapSquareId, Scene, { log() {}, warn(...args: unknown[]) { throw Error(JSON.stringify(args)); } });
const worker = readFileSync(new URL("../render/loader/SdMapDataLoader.ts", import.meta.url), "utf8");
function block(start: string, end: string, args: string[]) {
    const from = worker.indexOf(start), to = worker.indexOf(end, from);
    assert(from >= 0 && to > from);
    return new Function(...args, ts.transpileModule(worker.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText);
}
const apply = block("        // Apply loc overrides to scene builder", "        // Apply loc spawns", ["state", "locOverrides", "mapX", "mapY", "baseX", "baseY"]);
const spawn = block("        // Apply loc spawns", "        if (terrainOverrides", ["state", "locSpawns", "baseX", "baseY"]);
const inject = block("        // Inject extra locs", "        console.timeEnd", ["state", "extraLocsInput", "baseX", "baseY", "scene", "locLoadType"]);

async function main() {
for (const bridge of [false, true]) {
    const terrain: number[] = [];
    for (let p = 0; p < 4; p++) for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) {
        if (bridge && p === 2 && x === 1 && y === 2) terrain.push(0, 51);
        terrain.push(0, 0);
    }
    const position = ((bridge ? 2 : 0) << 12) + (1 << 6) + 2 + 1;
    const smart = position < 128 ? [position] : [(32768 + position) >> 8, (32768 + position) & 255];
    const loc = new Int8Array([2, ...smart, 40, 0, 0]);
    const template = bridge ? [[[0]], [[(2 << 24) | 2]]] : [[[2]]];
    const plane = bridge ? 1 : 0;
    const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
        newTerrainFormat: true, centerLocHeightWithSize: true,
        locOverrides: new Map(), locSpawns: new Map(), terrainOverrides: new Map(),
        loadInstanceRegionArchives: () => new Map([[0, { terrain: new Int8Array(terrain), loc }]]),
        addTileModels() {},
        locTypeLoader: { load: (id: number) => ({ sizeX: id === 1 ? 2 : 1, sizeY: 1, clipType: id === 1 ? 2 : 0,
            blocksProjectile: true, seqId: 999, seqRandomStart: false, isInteractive: 1, contourGroundType: 0 }) },
    });
    for (const kind of ["hide", "mask", "mismatch", "move", "replace", "temporary", "named", "restore"] as const) {
        let input: any;
        const animations = new Map<string, {
            newId: number; seqId: number; matchType: number; matchRotation: number;
            sourceKey?: string; seqStartCycle?: number; seqRandomStart?: boolean;
        }>([[`2,5,${plane},-110`, { newId: kind === "replace" ? 2 : 1, seqId: 700,
            matchType: 10, matchRotation: kind === "temporary" ? 0 : 1,
            seqStartCycle: 123, seqRandomStart: false }]]);
        if (kind === "named") {
            for (const [index, sourceKey] of ["legacy:🍄,a", "legacy:b"].entries()) {
                animations.set(`2,5,${plane},-1@${encodeURIComponent(sourceKey)}`, {
                    newId: 1, seqId: 701 + index, matchType: 10, matchRotation: 0,
                    sourceKey, seqStartCycle: 123 + index * 50, seqRandomStart: false,
                });
            }
        }
        const host: any = {
            osrsClient: { loadedCache: true, worldViewManager: { getWorldEntity() {}, createWorldView() {} },
                workerPool: { async queueLoad(_loader: unknown, value: unknown) { input = value; } } },
            worldEntityOverlays: new Map(), worldEntityLocAnimations: new Map([[1, animations]]),
            worldEntityLoadTokens: new Map(), nextWorldEntityLoadToken: 1,
            mapManager: { worldEntityMapIds: new Set(), loadingMapIds: new Set() }, maxLevel: 3,
        };
        const changes: WorldLocChange[] = kind === "restore" ? [] : [{
            oldId: kind === "mask" ? -1 : 1, newId: kind === "hide" || kind === "mask" || kind === "mismatch" ? 0 : kind === "replace" ? 2 : 1,
            x: 998, y: 2001, level: plane - 1, matchType: 10, matchRotation: kind === "mismatch" ? 2 : 1,
            ...(kind === "move" ? { moveToX: 999, moveToY: 2001, newRotation: 0 } : {}),
        }];
        if (kind === "temporary" || kind === "named") {
            changes[0].newId = 0;
            changes.push({ oldId: 0, newId: 1, x: 998, y: 2001, level: plane - 1,
                matchType: 10, newRotation: 0, ...(kind === "named" ? {sourceKey: "legacy:🍄,a"} : {}) });
            if (kind === "named") changes.push({...changes[1], sourceKey: "legacy:b"});
        }
        // A separate injected source at the same tile must not inherit a cache-root edit.
        await load(host, 1, template, 6, 6, 1000, 2000, 8, 8,
            [{ sourceKey: "sibling", id: 2, x: 998, y: 2001, level: plane - 1, shape: 10, rotation: 0 }],
            -1, [], 1, false, changes);
        assert.deepEqual(host.worldEntityOverlays.get(1).templateLocChanges, changes);
        assert.equal(animations.size, kind === "named" ? 3 : 1, "geometry snapshots do not mutate animation ownership");
        apply({ sceneBuilder: builder }, input.locOverrides, 201, 201, 0, 0);
        spawn({ sceneBuilder: builder }, input.locSpawns, 0, 0);
        const scene = builder.buildInstanceScene(template, 0, 0, 104, 104, false, LocLoadType.NO_MODELS);
        inject({ sceneBuilder: builder }, input.extraLocs, 0, 0, scene, LocLoadType.NO_MODELS);
        const collisionPlane = plane;
        const unchanged = kind === "restore" || kind === "mismatch";
        const blocked = (x: number, y: number) => (scene.collisionMaps[collisionPlane].getFlag(x, y) & F.OBJECT) !== 0;
        assert.equal(blocked(2, 5), unchanged || kind === "temporary" || kind === "named", `${kind}: original template collision`);
        assert.equal((scene.collisionMaps[0].getFlag(2, 6) & F.OBJECT) !== 0, unchanged,
            `${kind}: bridge-projected tail is suppressed/restored with its root`);
        assert.equal((scene.collisionMaps[plane].getFlag(3, 5) & F.OBJECT) !== 0, kind === "move" || kind === "temporary" || kind === "named", `${kind}: moved collision follows its destination`);
        assert(scene.tiles[plane][2][5]?.locs.some(l => l.sourceKey === "sibling"), "injected sibling survives template suppression");
        const picks = collectTileLocPickEntries(scene.tiles[plane][2][5], 2, 5).filter(p => p.sourceKey !== "sibling");
        assert.deepEqual(picks.map(p => p.id), kind === "named" ? [1, 1] : unchanged || kind === "temporary" ? [1] : kind === "replace" ? [2] : [],
            `${kind}: picking follows effective template geometry`);
        if (kind === "named") assert.deepEqual(picks.map(p => builder.getLocInteractionSourceKey(p.sourceKey)).sort(),
            ["legacy:🍄,a", "legacy:b"].sort(), "coincident named spawns retain independent interaction identities");
        if (kind === "named") {
            for (const [index, sourceKey] of ["legacy:🍄,a", "legacy:b"].entries()) {
                const animated = scene.tiles[plane][2][5]?.locs.find(l =>
                    builder.getLocInteractionSourceKey(l.sourceKey) === sourceKey)?.entity;
                assert(animated instanceof LocEntity);
                assert.equal(animated.seqId, 701 + index, "named animation cannot bleed into a coincident sibling");
                assert.equal(animated.seqStartCycle, 123 + index * 50, "worker preserves each source's replay clock");
                assert.equal(animated.seqRandomStart, false);
            }
        }
        if (unchanged || kind === "temporary" || kind === "replace") {
            const animated = scene.tiles[plane][2][5]?.locs.find(l => l.sourceKey !== "sibling")?.entity;
            assert(animated instanceof LocEntity);
            assert.equal(animated.seqId, 700, `${kind}: unnamed animation follows final geometry on relative bridge planes`);
            assert.equal(animated.seqStartCycle, 123, "unnamed replay retains its clock through worker projection");
            assert.equal(animated.seqRandomStart, false);
        }
        const sibling = scene.tiles[plane][2][5]?.locs.find(l => l.sourceKey === "sibling")?.entity;
        assert(sibling instanceof LocEntity);
        assert.equal(sibling.seqId, 999, "an independent extra cannot borrow the template source's animation");
        if (kind === "temporary") assert.equal(builder.getLocInteractionSourceKey(picks[0].sourceKey), undefined,
            "synthetic worker spawn slots are not authored interaction names");
        if (kind === "move") assert.equal((scene.collisionMaps[plane].getFlag(4, 5) & F.OBJECT) !== 0, true, "replacement rotation changes the footprint");
        // Another entity with no edits must not borrow the first entity's snapshot.
        await load(host, 2, template, 6, 6, 1000, 2000, 8, 8, [], -1, [], 1);
        assert.equal(input.locOverrides, undefined);
        assert.equal(input.locSpawns, undefined);
        apply({ sceneBuilder: builder }, input.locOverrides, 202, 202, 0, 0);
        spawn({ sceneBuilder: builder }, input.locSpawns, 0, 0);
        const restored = builder.buildInstanceScene(template, 0, 0, 104, 104, false, LocLoadType.NO_MODELS);
        assert.equal((restored.collisionMaps[plane].getFlag(3, 5) & F.OBJECT) !== 0, false, "a reused worker does not retain temporary spawns");
        const restoredLoc = restored.tiles[plane][2][5]?.locs[0]?.entity;
        assert(restoredLoc instanceof LocEntity);
        assert.equal(restoredLoc.seqId, 999, "worker reuse clears animation overrides with their scene");
        assert.equal(restoredLoc.seqStartCycle, undefined);
        assert.deepEqual(host.worldEntityOverlays.get(2).templateLocChanges, []);
    }
}
}
main().catch(error => { console.error(error); process.exitCode = 1; });
