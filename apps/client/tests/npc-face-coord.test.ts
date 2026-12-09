// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NpcUpdateDecoder } from "../game/sync/NpcUpdateDecoder";

// One new NPC with a sequence and a face-coord block, laid out as kit-protocol writes them.
const bits: number[] = [];
const put = (n: number, v: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1);
};
put(8, 0); // no previous NPCs
put(16, 5); // npc id
put(1, 1); // needs an update
put(1, 0); // no world view
put(1, 0); // no teleport
put(5, 0); // dy
put(5, 0); // dx
put(3, 0); // spawn direction
put(14, 1); // type
put(16, 0xffff);
while (bits.length % 8) bits.push(0);
const bytes: number[] = [];
for (let i = 0; i < bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8).join(""), 2));
}
bytes.push(0x4 | 0x10); // FACE_COORD | SEQUENCE
bytes.push(0x03, 0xe8, 7); // seq 1000, delay 7
bytes.push(0x0c, 0x96, 0x0c, 0x92, 0); // face 3222, 3218, not instant

const frame = new NpcUpdateDecoder().decode(new Uint8Array(bytes), {
    large: false,
    loopCycle: 0,
    clientCycle: 0,
    localTileX: 3220,
    localTileY: 3218,
    level: 0,
});
const block = frame.updateBlocks.get(5);
assert.deepEqual(block?.seq, { id: 1000, delay: 7 });
assert.deepEqual(block?.faceCoord, { x: 3222, y: 3218, instant: false });

// More than two steps in a tick: a near re-add with a glide block keeps and moves the NPC.
const glide = JSON.parse(readFileSync(path.join(__dirname, "../../../engine/fixtures/npc-glide.json"), "utf8"));
const glideDecoder = new NpcUpdateDecoder();
const opts = { large: false, loopCycle: 0, clientCycle: 0, localTileX: 3220, localTileY: 3218, level: 0 };
glideDecoder.decode(Uint8Array.from(Buffer.from(glide.first, "hex")), opts);
const glided = glideDecoder.decode(Uint8Array.from(Buffer.from(glide.second, "hex")), opts);
assert.deepEqual(glided.removals, [], "not respawned");
assert.equal(glided.spawns[0]?.glide, 1, "walks there");
assert.equal(glided.spawns[0]?.teleport, false);
assert.equal(glided.spawns[0]?.tileX, 3223);

console.log("npc face coord check passed");
