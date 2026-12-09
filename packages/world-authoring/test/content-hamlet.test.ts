// The worked example of the behaviour spec (§6, "The Quiet Spring" in rooms/hamlet) against the content rules.

import { ROOMS } from "./fixtures.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { buildBundle, sha256 } from "../src/bundle.ts";
import { bundleContent } from "../src/content/pack.ts";
import { checkSlugWithContent } from "../src/content/run.ts";
import { Library, loadRoom } from "../src/room.ts";

const opts = { roomsDir: ROOMS, regionsFile: false as const, overlaps: false, writeLock: false, lockBase: null };

test("the §6.2 example passes check: its Drink op is a script with the `flowing` node (the fix of the spec's fixture)", () => {
    const r = checkSlugWithContent("hamlet", opts);
    assert.deepEqual(r.errors, []);
    // Runic's local connected rooms remain unpublished upstream drafts.
    assert.deepEqual(r.warnings, [
        {rule:"exit",at:"$.exits[0]",message:'exit "the woodland trail" leads to "whispering-wood", which is draft (it must be proposed before this exit can be)'},
        {rule:"exit",at:"$.exits[1]",message:'exit "spare room" leads to "spare-room", which is draft (it must be proposed before this exit can be)'},
        {rule:"exit",at:"$.exits[2]",message:'exit "castle steps" leads to "unclaimed-hall", which is draft (it must be proposed before this exit can be)'},
    ]);
    assert.ok(r.ok);
    const { completion, transcripts, ...counts } = r.info.content!;
    assert.deepEqual(counts, { format: 2, objects: 3, npcs: 1, items: 0, zones: 1, triggers: 1, dialogue: 0, quests: 1, allocated: false });
    // B2: the completion search and the transcript replay ran (test/content-sim.test.ts holds the detail)
    assert.equal(completion?.["quiet-spring"].actions, 5);
    assert.equal(transcripts, 1);
});

test("the hamlet bundle carries content.json as written and names the world pack; it is deterministic", () => {
    const lib = new Library();
    const content = bundleContent(ROOMS, "hamlet")!;
    const a = buildBundle(loadRoom(ROOMS, "hamlet"), lib, content);
    const b = buildBundle(loadRoom(ROOMS, "hamlet"), lib, bundleContent(ROOMS, "hamlet"));
    assert.equal(a.hash, b.hash);
    assert.deepEqual(Object.keys(a.manifest.files).sort(), ["content.json", "host.json", "locs.bin", "room.json", "terrain.bin"]);
    assert.equal(a.manifest.files["content.json"].sha256, sha256(readFileSync(path.join(ROOMS, "hamlet/content.json"))));
    assert.match(content.pack.name, /^world-[0-9a-f]{12}$/);
    assert.deepEqual(a.manifest.content, { sha256: content.pack.sha256, worldPack: content.pack.name });
    assert.equal(sha256(content.pack.json), content.pack.sha256);
    // the pack holds the whole world: the quest, its people and things, and the lock
    const pack = JSON.parse(content.pack.json);
    assert.deepEqual(Object.keys(pack.items), ["maud-key", "spring-water", "tin-cup"]);
    assert.equal(pack.lock.quests["quiet-spring"].done, 40);
});
