// @test-environment: unit
// The engine's world entity messages decode into the payloads the scene and entity handlers read.
import assert from "node:assert/strict";

import { encodeDownstream } from "@runic/protocol/wire";
import { encodeWith } from "@runic/protocol/wireRuntime";

import { handleDownstream } from "../network/serverConnection/handlers/frame";
import { subscribeRebuildWorldEntity, subscribeWorldEntityInfo } from "../network/serverConnection/subscriptions/sync";

const rebuilds: any[] = [];
const infos: any[] = [];
subscribeRebuildWorldEntity((p) => rebuilds.push(p));
subscribeWorldEntityInfo((p) => infos.push(p));

const chunk = (480 << 14) | (800 << 3);
const template = [0, 1, 2, 3].map((plane) =>
    Array.from({ length: 13 }, (_, x) => Array.from({ length: 13 }, (_, y) => (x === 6 && y === 6 ? chunk | (plane << 24) : -1))),
);
const rebuild = {
    type: "rebuild_worldentity",
    payload: {
        entityIndex: 3426, configId: 2, sizeX: 8, sizeZ: 8, zoneX: 480, zoneZ: 800, regionX: 480, regionY: 800,
        forceReload: false, templateChunks: template, xteaKeys: [[0, 0, 0, 0]],
        buildAreas: [{ sourceBaseX: 3840, sourceBaseY: 6400, destBaseX: 15680, destBaseY: 6976, planes: 4, rotation: 0 }],
        extraLocs: [{ id: 59620, x: 3844, y: 6406, level: 1, shape: 10, rotation: 0 }], extraNpcs: [],
        worldX: 3054, worldY: 3193, basePlane: 1,
    },
};
const pose = { x: 3054 * 128, y: 0, z: 3193 * 128, orientation: 0 };
const spawn = {
    type: "worldentity_info",
    payload: { oldCount: 0, oldUpdates: [], newSpawns: [{ entityIndex: 3426, sizeX: 8, sizeZ: 8, configId: 2, drawMode: 1, position: pose }] },
};
const glide = {
    type: "worldentity_info",
    payload: { oldCount: 1, oldUpdates: [{ updateType: 2, positionDelta: { x: 0, y: 0, z: -192, orientation: 0 } }], newSpawns: [] },
};
const frame = (tick: number, world: any[]) => encodeWith(encodeDownstream, {
    type: "frame",
    payload: { tick, time: 0, vars: [], ui: [], chat: [], world, events: [], receipts: [], inventories: [] },
} as any);

handleDownstream(frame(1, [rebuild, spawn]), () => true);
handleDownstream(frame(2, [glide]), () => true);

assert.equal(rebuilds.length, 1);
const r = rebuilds[0];
assert.equal(r.entityIndex, 3426);
assert.deepEqual([r.worldX, r.worldY, r.basePlane], [3054, 3193, 1]);
assert.deepEqual(r.templateChunks, template);
assert.deepEqual(r.mapRegions, [(60 << 8) | 100], "the source map square, derived from the template");
assert.equal(r.buildAreas[0].destBaseX, 15680);

assert.equal(infos.length, 2, "the scene, then the spawn, then the glide");
assert.deepEqual(infos[0].newSpawns[0].position, pose);
assert.equal(infos[0].newSpawns[0].mask, undefined);
assert.equal(infos[1].oldCount, 1);
assert.equal(infos[1].oldUpdates[0].updateType, 2);
assert.deepEqual(infos[1].oldUpdates[0].positionDelta, { x: 0, y: 0, z: -192, orientation: 0 });
assert.equal(infos[1].oldUpdates[0].mask, undefined);
console.log("world entity rebuilds and info decode for the client");
