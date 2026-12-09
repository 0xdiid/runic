// @test-environment: unit
// Replays the engine's player sync for two viewers while bob dies, respawns and teleports
// (engine/fixtures/player-sync-respawn.json, from kit-sim's pvp tests): each viewer holds bob
// exactly while the server says he is in view, at his tile, with his appearance.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { PlayerEcs } from "../game/ecs/PlayerEcs";
import { PlayerMovementSync } from "../game/movement/PlayerMovementSync";
import { PlayerSyncContext } from "../game/sync/PlayerSyncContext";
import { PlayerSyncManager } from "../game/sync/PlayerSyncManager";
import { PlayerUpdateDecoder } from "../game/sync/PlayerUpdateDecoder";

const fixture = JSON.parse(
    readFileSync(path.join(__dirname, "../../../engine/fixtures/player-sync-respawn.json"), "utf8"),
);
const bob = fixture.bob as number;
const viewers = { carol: new PlayerSyncContext(), dave: new PlayerSyncContext() };
const decoder = new PlayerUpdateDecoder();
// Dave's client applies each frame to its player ECS, as OsrsClient does.
const ecs = new PlayerEcs();
const manager = new PlayerSyncManager({ ecs, movementSync: new PlayerMovementSync(ecs) });
const lastAppearance: Record<string, number> = {};
for (const [i, f] of (fixture.frames as any[]).entries()) {
    for (const [name, ctx] of Object.entries(viewers)) {
        const v = f[name];
        const bytes = Uint8Array.from(Buffer.from(v.packet, "hex"));
        ctx.setBase(v.baseX, v.baseY);
        ctx.setLocalIndex(v.localIndex);
        let frame;
        try {
            frame = decoder.decode(bytes, ctx, { packetSize: bytes.length, loopCycle: i });
        } catch (e) {
            throw new Error(`${f.step} (${i}): ${name}: ${e}`);
        }
        if (frame.updateBlocks.get(bob)?.appearance) lastAppearance[name] = i;
        const me = ctx.stateFor(v.localIndex);
        const [bx, by, level] = f.bob;
        const inView =
            level === me.level && Math.max(Math.abs(bx - me.tileX), Math.abs(by - me.tileY)) <= 15;
        const s = ctx.stateFor(bob);
        assert.equal(s.active, inView, `${f.step} (${i}): ${name} holds bob while he is in view`);
        if (inView) {
            assert.deepEqual([s.tileX, s.tileY, s.level], f.bob, `${f.step} (${i}): ${name} sees bob's tile`);
        }
        if (name === "dave") {
            manager.handleFrame(frame);
            const pid = ecs.getIndexForServerId(bob);
            assert.equal(pid !== undefined, inView, `${f.step} (${i}): dave's ECS holds bob while in view`);
            if (pid !== undefined && f.step !== "with dave") {
                const tile = [ecs.getX(pid) >> 7, ecs.getY(pid) >> 7, ecs.getLevel(pid)];
                if (frame.spawns.some((sp) => sp.index === bob) || f.step === "to dave") {
                    assert.deepEqual(tile, f.bob, `${f.step} (${i}): bob is drawn at his tile`);
                }
                assert.equal(ecs.getIsHidden(pid), false);
            }
        }
        if (frame.spawns.some((sp) => sp.index === bob)) {
            assert.equal(lastAppearance[name], i, `${f.step}: a re-added bob comes with his appearance`);
        }
    }
}
console.log("Viewers hold a player through death, respawn and teleports");
