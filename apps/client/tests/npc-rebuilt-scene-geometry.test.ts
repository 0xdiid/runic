// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { NpcInstanceFlushController } from "../game/npc/NpcInstanceFlushController";
import { createNpcData } from "../render/npc/NpcData";

const source = ts.createSourceFile("map.ts", readFileSync(new URL("../render/WebGLMapSquare.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const fn = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "resolveNpcOwnerPlacement")!;
const js = ts.transpileModule(fn.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const place = new Function("Scene", "getMapIndexFromTile", "getWorldEntityOverlayMapId", `${js}; return resolveNpcOwnerPlacement;`)(
    { MAP_SQUARE_SIZE: 64 }, (n: number) => n >> 6, () => -2);

async function run() {
    let applied = false;
    const map = { getRenderBaseTileX: () => 3792, getRenderBaseTileY: () => 6352,
        refreshNpcGeometry: (...args: any[]) => {
            const npc = args.at(-1).npcs[0];
            assert.deepEqual([npc.tileX, npc.tileY], [52, 51]);
            const p = place((60 << 8) | 100, 60, 100, 3792, 6352, npc.tileX, npc.tileY, 1, -1);
            assert.equal(p.mapX * 8192 + p.startX, 3844 * 128 + 64);
            assert.equal(p.mapY * 8192 + p.startY, 6403 * 128 + 64);
            applied = true;
        } };
    const manager = { currentMapX: -1, currentMapY: -1, worldEntityMapIds: new Set(),
        isMapInCurrentGrid: () => false, getMap: () => map, loadMap: () => assert.fail("resident scene must not load a normal map") };
    const renderer = { app: {}, npcProgram: {}, textureArray: {}, textureMaterials: {}, waterTextures: {}, sceneUniformBuffer: {},
        mapManager: manager, instanceActive: true, instanceRegionX: 480, instanceRegionY: 800, maxLevel: 3 };
    const npc = { serverId: 99, typeId: 14965, x: 3844, y: 6403, level: 1 };
    const controller = new NpcInstanceFlushController({ getRenderer: () => renderer,
        workerPool: { setNpcInstances: async () => {}, queueNpcGeometry: async (_x: number, _y: number, _level: number, _textures: number[], baseX: number, baseY: number) => ({
            loadedTextures: new Map(), npcs: [createNpcData({ typeId: 14965, idleAnim: {} as any, walkAnim: undefined }, npc, baseX, baseY)] }) },
        getSeqTypeLoader: () => ({}), getSeqFrameLoader: () => ({}), getNpcTypeLoader: () => ({}), getBasTypeLoader: () => ({}) } as any);
    controller.instanceMap.set("sid:99", npc);
    controller.markMapPendingReload((60 << 8) | 100);
    controller.scheduleFlush();
    for (let i = 0; i < 50 && !applied; i++) await new Promise(r => setTimeout(r, 0));
    assert.ok(applied, "rebuilt scene outside normal streaming grid must receive NPC geometry");
    assert.equal(controller.mapsPendingReload.size, 0);
    console.log("Rebuilt scene NPC refresh preserves world position outside the normal streaming grid");
}
void run().catch(err => { console.error(err); process.exitCode = 1; });
