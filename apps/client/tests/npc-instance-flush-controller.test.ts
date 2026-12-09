// @test-environment: unit
import assert from "node:assert/strict";

import { NpcInstanceFlushController } from "../game/npc/NpcInstanceFlushController";
import { addUnbatchedNpcRenderData } from "../render/render/draw";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

async function waitFor(predicate: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 50; attempt++) {
        if (predicate()) return;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    throw new Error("Timed out waiting for NPC geometry flush");
}

async function staleAppearanceRefreshIsNeverApplied(): Promise<void> {
    const firstGeometry = deferred<any>();
    const instanceSnapshots: number[] = [];
    const appliedGeometry: number[] = [];
    let latestTypeId = -1;
    let geometryCalls = 0;

    const map = {
        getRenderBaseTileX: () => 64,
        getRenderBaseTileY: () => 128,
        refreshNpcGeometry: (...args: any[]) => {
            appliedGeometry.push(args.at(-1).appearanceVersion);
        },
    };
    const mapManager = {
        currentMapX: 1,
        currentMapY: 2,
        worldEntityMapIds: new Set<number>(),
        isMapInCurrentGrid: () => true,
        getMap: () => map,
        loadMap: () => undefined,
    };
    const workerPool = {
        setNpcInstances: async (instances: Array<{ typeId: number }>) => {
            latestTypeId = instances[0]?.typeId ?? -1;
            instanceSnapshots.push(latestTypeId);
        },
        queueNpcGeometry: () => {
            geometryCalls++;
            if (geometryCalls === 1) return firstGeometry.promise;
            return Promise.resolve({
                mapX: 1,
                mapY: 2,
                appearanceVersion: latestTypeId,
                loadedTextures: new Map(),
                vertices: new Uint8Array(),
                indices: new Int32Array(),
                npcs: [],
            });
        },
    };
    const renderer = {
        app: {},
        npcProgram: {},
        textureArray: {},
        textureMaterials: {},
        waterTextures: {},
        sceneUniformBuffer: {},
        mapManager,
        maxLevel: 3,
        loadedTextureIds: new Set<number>(),
        updateTextureArray: () => undefined,
    };
    const controller = new NpcInstanceFlushController({
        getRenderer: () => renderer,
        workerPool,
        getSeqTypeLoader: () => ({}),
        getSeqFrameLoader: () => ({}),
        getNpcTypeLoader: () => ({ load: () => ({}) }),
        getBasTypeLoader: () => ({}),
    } as any);

    const mapId = (1 << 8) | 2;
    const instance = { serverId: 1, typeId: 1, x: 64, y: 128, level: 0 };
    controller.instanceMap.set("sid:1", instance);
    controller.markMapPendingReload(mapId);
    controller.scheduleFlush();

    await waitFor(() => geometryCalls === 1);

    instance.typeId = 2;
    controller.markMapPendingReload(mapId);
    controller.scheduleFlush();
    firstGeometry.resolve({
        mapX: 1,
        mapY: 2,
        appearanceVersion: 1,
        loadedTextures: new Map(),
        vertices: new Uint8Array(),
        indices: new Int32Array(),
        npcs: [],
    });

    await waitFor(() => appliedGeometry.length === 1);

    assert.deepEqual(instanceSnapshots, [1, 2]);
    assert.deepEqual(appliedGeometry, [2]);
    assert.equal(controller.mapsPendingReload.size, 0);
}

function serverSpawnRendersBeforeMapBatchRefresh(): void {
    const unbatchedMap = {
        mapX: 50,
        mapY: 50,
        npcEntityIds: [] as number[],
        drawCallNpc: undefined,
        getRenderBaseTileX: () => 50 * 64,
        getRenderBaseTileY: () => 50 * 64,
        getLocalTileSpan: () => 64,
    };
    const existingMap = {
        mapX: 51,
        mapY: 50,
        npcEntityIds: [2, 3],
        drawCallNpc: {},
        getRenderBaseTileX: () => 51 * 64,
        getRenderBaseTileY: () => 50 * 64,
        getLocalTileSpan: () => 64,
    };
    const mapByNpc = new Map<number, any>([
        [1, unbatchedMap],
        [2, existingMap],
        [3, existingMap],
    ]);
    const ecs = {
        getServerLinkedEcsIds: () => [1, 2, 3],
        getWorldViewId: () => -1,
        getNpcTypeId: (id: number) => 100 + id,
        getMapX: (id: number) => mapByNpc.get(id).mapX,
        getMapY: (id: number) => mapByNpc.get(id).mapY,
        getWorldX: (id: number) => mapByNpc.get(id).mapX * 8192 + 64 + id * 128,
        getWorldY: (id: number) => mapByNpc.get(id).mapY * 8192 + 192 + id * 128,
        getLevel: () => 0,
        getRotation: () => 0,
        getServerId: (id: number) => 500 + id,
        getColorOverride: () => ({
            hue: 0,
            sat: 0,
            lum: 0,
            amount: 0,
            startCycle: 0,
            endCycle: 0,
        }),
    };
    const host = {
        unifiedActorData: true,
        loadNpcs: true,
        actorRenderCount: 0,
        actorRenderData: new Uint16Array(16 * 8),
        unbatchedNpcRenderEntries: [] as any[],
        osrsClient: { npcEcs: ecs },
        mapManager: {
            visibleMapCount: 2,
            visibleMaps: [unbatchedMap, existingMap],
        },
        getEffectiveNpcType: () => ({}),
        // NPC 2 already has a valid map draw entry. NPC 3 is present in that
        // batch but currently suppressed, so it must use the immediate path.
        shouldRenderNpcFromMap: (_map: any, id: number) => id === 2,
    };

    addUnbatchedNpcRenderData(host as any);

    assert.equal(host.actorRenderCount, 2);
    assert.deepEqual(
        host.unbatchedNpcRenderEntries.map((entry) => entry.ecsId),
        [1, 3],
    );
    assert.deepEqual(
        host.unbatchedNpcRenderEntries.map((entry) => entry.dataOffset),
        [0, 1],
    );
}

async function presenterWithoutGeometryHostDrainsPendingMaps(): Promise<void> {
    let ready = false;
    const controller = new NpcInstanceFlushController({
        getRenderer: () => undefined,
        isPresenterReady: () => ready,
        workerPool: { setNpcInstances: async () => {} } as any,
        getSeqTypeLoader: () => undefined as any,
        getSeqFrameLoader: () => undefined as any,
        getNpcTypeLoader: () => undefined as any,
        getBasTypeLoader: () => undefined as any,
    });
    const pendingTimer = () => (controller as any).flushFallbackTimer;

    controller.markMapPendingReload(1);
    controller.scheduleFlush();
    await waitFor(() => pendingTimer() !== undefined);
    assert.deepEqual([...controller.mapsPendingReload], [1], "maps wait for a presenter that is not ready");

    controller.clearLocal();
    ready = true;
    controller.markMapPendingReload(1);
    controller.scheduleFlush();
    await waitFor(() => controller.mapsPendingReload.size === 0);
    assert.equal(pendingTimer(), undefined, "a ready presenter without NPC geometry gets no retry timer");
}

async function run(): Promise<void> {
    await presenterWithoutGeometryHostDrainsPendingMaps();
    await staleAppearanceRefreshIsNeverApplied();
    serverSpawnRendersBeforeMapBatchRefresh();
}

void run()
    .then(() => {
        console.log("NPC visibility and refresh regression tests passed");
    })
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
