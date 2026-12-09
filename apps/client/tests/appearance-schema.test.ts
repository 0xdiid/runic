// @test-environment: unit
// A non-OSRS appearance schema: the engine's player sync for it (engine/fixtures/appearance-schema.json,
// from kit-protocol's appearance_schema test) decodes back to the design with the same schema.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { decodeAppearanceBinary } from "../game/sync/AppearanceDecoder";
import { OSRS_APPEARANCE_SCHEMA } from "../game/sync/AppearanceSchema";
import { PlayerSyncContext } from "../game/sync/PlayerSyncContext";
import { PlayerUpdateDecoder } from "../game/sync/PlayerUpdateDecoder";
import {
    PLAYER_BODY_RECOLOR_FROM_1 as f1,
    PLAYER_BODY_RECOLOR_FROM_2 as f2,
    PLAYER_BODY_RECOLOR_TO_1 as t1,
    PLAYER_BODY_RECOLOR_TO_2 as t2,
    recolorBody,
} from "../rs/config/player/PlayerDesignColors";

const fixture = JSON.parse(
    readFileSync(path.join(__dirname, "../../../engine/fixtures/appearance-schema.json"), "utf8"),
);
const bytes = Uint8Array.from(Buffer.from(fixture.packet, "hex"));
const ctx = new PlayerSyncContext();
ctx.setBase(fixture.baseX, fixture.baseY);
ctx.setLocalIndex(fixture.id);
const frame = new PlayerUpdateDecoder().decode(bytes, ctx, { packetSize: bytes.length, loopCycle: 1 });
const block = frame.updateBlocks.get(fixture.id)?.appearance?.payload;
assert.ok(block instanceof Uint8Array, "the spawn carries an appearance block");

const a = decodeAppearanceBinary(block, fixture.schema);
assert.ok(a);
assert.equal(a.gender, 2);
assert.deepEqual(a.headIcons, { prayer: 4 });
assert.equal(a.headIconPk, -1, "no skull byte in this schema");
assert.equal(a.equipment.length, 14);
assert.equal(a.equipment[0], 4151);
assert.equal(a.equipment[11], 1038);
// Slot 1 shows kit 0 under no item; the two kit-only slots show kits 1 and 2.
assert.deepEqual(a.kits, [30, 40, 50]);
assert.deepEqual(a.colors, [7, 12]);
assert.equal(a.name, "pip");
assert.equal(a.combatLevel, 3);

// The OSRS table misreads the same block: the schema is what both sides agree on.
const osrs = decodeAppearanceBinary(block, OSRS_APPEARANCE_SCHEMA);
assert.notEqual(osrs?.name, "pip");

// Declared slot bases (kits at 1024, items at 4096) carry kit ids past 255.
const wide = JSON.parse(
    readFileSync(path.join(__dirname, "../../../engine/fixtures/appearance-slot-bases.json"), "utf8"),
);
const wideBytes = Uint8Array.from(Buffer.from(wide.packet, "hex"));
const wideCtx = new PlayerSyncContext();
wideCtx.setBase(wide.baseX, wide.baseY);
wideCtx.setLocalIndex(wide.id);
const wideFrame = new PlayerUpdateDecoder().decode(wideBytes, wideCtx, { packetSize: wideBytes.length, loopCycle: 1 });
const wideBlock = wideFrame.updateBlocks.get(wide.id)?.appearance?.payload;
assert.ok(wideBlock instanceof Uint8Array);
const w = decodeAppearanceBinary(wideBlock, wide.schema);
assert.deepEqual(w?.kits, [300, 2000, 50]);
assert.equal(w?.equipment[0], 4151);
assert.equal(w?.equipment[11], 1038);

// Three steps in a tick: a near teleport flagged walk glides along a stepped path.
const glide = JSON.parse(readFileSync(path.join(__dirname, "../../../engine/fixtures/player-glide.json"), "utf8"));
const glideCtx = new PlayerSyncContext();
glideCtx.setBase(glide.baseX, glide.baseY);
glideCtx.setLocalIndex(glide.id);
const decoder = new PlayerUpdateDecoder();
for (const [i, hexPacket] of [glide.first, glide.second].entries()) {
    const b = Uint8Array.from(Buffer.from(hexPacket, "hex"));
    const f = decoder.decode(b, glideCtx, { packetSize: b.length, loopCycle: 1 + i });
    if (i === 0) continue;
    const move = f.movements.find((m) => m.index === glide.id);
    assert.equal(move?.mode, "walk", "glides, does not teleport");
    assert.deepEqual(move?.directions?.length, 3);
    assert.equal(move?.snap, undefined);
}

// Without schema recolours a body gets OSRS's PlayerComposition recolours, in its order (CLI-24).
{
    const colors = [3, 10, 0, 5, 12];
    const want: number[][] = [];
    for (let c = 0; c < 5; c++) {
        if (colors[c] < t1[c].length) want.push([f1[c] & 0xffff, t1[c][colors[c]] & 0xffff]);
        if (colors[c] < t2[c].length) want.push([f2[c] & 0xffff, t2[c][colors[c]] & 0xffff]);
    }
    const got: number[][] = [];
    recolorBody({ recolor: (from, to) => got.push([from, to]) }, colors);
    assert.deepEqual(got, want);
}
