// @test-environment: unit
import assert from "node:assert/strict";
import { MapManager } from "../game/MapManager";
import { ClientState } from "../game/ClientState";
ClientState.inInstance = false;
const camera: any = {getPosX: () => 3046, getPosZ: () => 3207,
    frustum: {intersectsBox: () => true}};
for (const authoritativeBase of [true, false]) {
    const requested: number[] = [];
    const manager = new MapManager<any>(20, (x, y) => requested.push((x << 8) | y));
    const update = () => manager.update(3046, 3207, camera, 1, 1,
        authoritativeBase ? 3000 : undefined, authoritativeBase ? 3152 : undefined);
    update();
    const before = manager.getGridMapIdsSnapshot();
    const revision = manager.getGridRevision();
    assert.ok(before.length > 0);assert.ok(requested.length > 0);
    manager.clearMaps();requested.length = 0;
    assert.deepEqual(manager.getGridMapIdsSnapshot(), [], "cleared grid must not expose stale map IDs");
    update();
    assert.ok(manager.getGridRevision() > revision, "same-position rebuild starts a fresh stream generation");
    assert.deepEqual(manager.getGridMapIdsSnapshot(), before);
    assert.ok(requested.length > 0, "same-position rebuild requests its maps again");
    assert.ok(before.every(id => manager.isMapInTargetGrid(id >> 8, id & 255)));
}
console.log("Clearing maps rebuilds streaming at an unchanged scene base or legacy player position");
