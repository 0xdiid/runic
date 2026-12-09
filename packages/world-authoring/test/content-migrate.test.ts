// migrate-content (behaviour spec §4.5): ids on placements that carry specials; never on a pinned, proposed or live room.

import { ROOMS } from "./fixtures.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkWorldContent } from "../src/content/check.ts";
import { roomFacts } from "../src/content/facts.ts";
import { emptyWorld } from "../src/content/load.ts";
import { idFromName, migrateContent, migrateRefusal } from "../src/content/migrate.ts";
import { Library, loadRoom, serializeRoom, validateRoomShape } from "../src/room.ts";

const lib = new Library();

test("idFromName: the object's name as a slug", () => {
    assert.equal(idFromName("Dwarf chest"), "dwarf-chest");
    assert.equal(idFromName("Wizard's ear"), "wizards-ear");
    assert.equal(idFromName("3 stones"), "p-3-stones");
    assert.match(idFromName("A".repeat(80)), /^[a-z][a-z0-9-]{1,43}$/);
});

test("migrate-content refuses any pinned, proposed or live room", () => {
    assert.match(migrateRefusal(loadRoom(ROOMS, "office")) ?? "", /live/);
    const proposed = { ...loadRoom(ROOMS, "clearing"), slug: "elsewhere" };
    proposed.chain = { ...proposed.chain, roomId: 9 };
    assert.match(migrateRefusal(proposed) ?? "", /proposed/);
    assert.equal(migrateRefusal(loadRoom(ROOMS, "clearing")), null);
});

test("migrate-content names every placement under a special, uniquely, once", () => {
    for (const slug of ["clearing", "hamlet"]) {
        const room = loadRoom(ROOMS, slug);
        // Start from an unmigrated copy even when the playable room already names placements.
        for (const placement of room.placements) delete placement.id;
        const { room: next, added } = migrateContent(room, lib);
        assert.ok(added.length >= Object.keys(room.specials).length, `${slug}: ${added.length}`);
        assert.equal(room.placements.some((p) => p.id !== undefined), false, "the input is not changed");
        const ids = next.placements.map((p) => p.id).filter(Boolean);
        assert.equal(new Set(ids).size, ids.length);
        assert.deepEqual(validateRoomShape(JSON.parse(serializeRoom(next))), []);
        assert.deepEqual(migrateContent(next, lib).added, [], "a second run adds nothing");
        // only placement ids, no content.json: the placement-id rule is the one that runs, and it is clean
        const r = checkWorldContent({ world: emptyWorld(), rooms: [{ content: { schema: 1, room: slug }, facts: roomFacts(next, lib) }] });
        assert.deepEqual([r.errors, r.warnings], [[], []]);
    }
});
