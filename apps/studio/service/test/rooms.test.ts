// Op ordering and last-writer-wins, the trail, and write batching.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { loadLibrary } from "../src/library.ts";
import type { Room } from "../../src/model/room.ts";
import { parseRoom } from "../../src/model/serialize.ts";
import { conflicts, resolveOp, RoomStore, summarize, worldState, type Editor } from "../src/rooms.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const officeFixture = path.join(repoRoot, "apps/studio/service/test/fixtures/office/room.json");
const schemaFile = path.join(repoRoot, "packages/world-authoring/schema/room.schema.json");

const A: Editor = { address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", label: "ann" };
const B: Editor = { address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", label: "deployer" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function roomsDir(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "builder-svc-rooms-"));
    mkdirSync(path.join(dir, "office"));
    cpSync(officeFixture, path.join(dir, "office/room.json"));
    mkdirSync(path.join(dir, "schema"));
    cpSync(schemaFile, path.join(dir, "schema/room.schema.json"));
    return dir;
}

const lib = await loadLibrary();
const office: Room = parseRoom(readFileSync(officeFixture, "utf8"));

test("summarize folds op labels with counts and caps the length", () => {
    assert.equal(summarize([{ type: "place", placement: { object: "plant", x: 1, y: 1, rot: 0 } }, { type: "place", placement: { object: "plant", x: 2, y: 1, rot: 0 } }, { type: "move", index: 0, x: 3, y: 3 }, { type: "setNarration", narration: { enter: [], look: [] } }]), "place plant ×2, move, narration");
    assert.ok(summarize(Array.from({ length: 40 }, (_, i) => ({ type: "place" as const, placement: { object: `object${i}`, x: 1, y: 1, rot: 0 as const } }))).length <= 72);
});

test("LWW: a solid placed over another removes it; walls on the same edge replace; different tiles coexist", () => {
    const free = { x: 8, y: 6 }; // an aisle tile of the office fixture
    const base: Room = { ...office, placements: [...office.placements, { object: "plant", x: free.x, y: free.y, rot: 0 }] };
    const idx = base.placements.length - 1;
    assert.deepEqual(conflicts(base, lib, { object: "plant", x: free.x, y: free.y, rot: 0 }, -1), [idx]);
    assert.deepEqual(conflicts(base, lib, { object: "plant", x: free.x + 1, y: free.y, rot: 0 }, -1), []);
    const resolved = resolveOp(base, lib, { op: { type: "place", placement: { object: "waterDispenser", x: free.x, y: free.y, rot: 0 } } });
    assert.equal(resolved.type, "batch");
    assert.deepEqual((resolved as { ops: unknown[] }).ops[0], { type: "remove", index: idx });
    // wall on the same tile + edge
    const wallIdx = base.placements.findIndex((p) => p.object === "drywall" || p.object === "partition");
    const wall = base.placements[wallIdx];
    const c = conflicts(base, lib, { object: "glassWall", x: wall.x, y: wall.y, rot: wall.rot }, -1);
    assert.ok(c.includes(wallIdx), `edge piece at ${wall.x},${wall.y} rot ${wall.rot} is displaced`);
});

test("ops apply in arrival order; indices are relocated by target; a stale index without a target is rejected cleanly", async () => {
    const dir = roomsDir();
    const store = new RoomStore({ roomsDir: dir, loadLibrary, commitIdleMs: 50, log: () => {} });
    await store.init();
    const applied: Array<{ seq: number; by: string }> = [];
    store.on("op", (a: { seq: number; by: Editor }) => applied.push({ seq: a.seq, by: a.by.label }));
    const n0 = store.get("office").room.placements.length;
    const r1 = store.applyOps("office", [{ id: "a1", op: { type: "place", placement: { object: "plant", x: 8, y: 6, rot: 0 } } }], A);
    const r2 = store.applyOps("office", [{ id: "b1", op: { type: "place", placement: { object: "plant", x: 8, y: 7, rot: 0 } } }], B);
    assert.deepEqual(r1.results, [{ id: "a1", seq: 1 }]);
    assert.deepEqual(r2.results, [{ id: "b1", seq: 2 }]);
    assert.equal(store.get("office").room.placements.length, n0 + 2);
    // B removes A's plant by target after A's index shifted (A removes an earlier placement first)
    const aPlant = { object: "plant", x: 8, y: 6, rot: 0 as const };
    store.applyOps("office", [{ op: { type: "remove", index: 0 }, target: store.get("office").room.placements[0] }], A);
    const r3 = store.applyOps("office", [{ op: { type: "remove", index: n0 }, target: aPlant }], B); // n0 was A's plant before the shift
    assert.ok("seq" in r3.results[0], "relocated by target");
    assert.ok(!store.get("office").room.placements.some((p) => p.object === "plant" && p.x === 8 && p.y === 6));
    const r4 = store.applyOps("office", [{ id: "bad", op: { type: "rotate", index: 999, rot: 1 } }], B);
    assert.match((r4.results[0] as { reason: string }).reason, /out of range/);
    assert.deepEqual(applied.map((a) => a.seq), [1, 2, 3, 4]);
    // trail: the tiles A and B touched, by them
    const trail = store.trail("office");
    assert.ok(trail.some((t) => t.key === "8,7" && t.by.label === "deployer"));
    await sleep(120);
    const onDisk = parseRoom(readFileSync(path.join(dir, "office/room.json"), "utf8"));
    assert.equal(onDisk.placements.length, store.get("office").room.placements.length, "without git the file is written after the idle time");
    rmSync(dir, { recursive: true, force: true });
});

test("the game's copy: a draft goes to review, publishing makes it live, later edits show as edited", async () => {
    const dir = roomsDir();
    const store = new RoomStore({ roomsDir: dir, loadLibrary, commitIdleMs: 50, log: () => {} });
    await store.init();
    const state = () => worldState(store.get("office").room, store.published("office"));
    store.setStatus("office", "draft", A);
    assert.equal(state(), "draft");
    await assert.rejects(store.publish("office", A), /not in review/);
    store.setStatus("office", "review", A);
    await store.publish("office", A);
    assert.equal(state(), "live");
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "in-game.json"), "utf8")), ["office"]);
    store.applyOps("office", [{ op: { type: "place", placement: { object: "plant", x: 2, y: 2, rot: 0 } } }], B);
    assert.equal(state(), "edited");
    store.mirrorPublished("office", { type: "place", placement: { object: "plant", x: 2, y: 2, rot: 0 } });
    assert.equal(state(), "live");
    store.setStatus("office", "review", B);
    await store.publish("office", A);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "in-game.json"), "utf8")), ["office"]);
    await store.flushAll();
    rmSync(dir, { recursive: true, force: true });
});
