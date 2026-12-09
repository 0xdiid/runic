// The content rules (behaviour spec §9.1, B1): their pure helpers, and the promise that a room without
// content.json or placement ids gets exactly the room check it got before world format 2.

import assert from "node:assert/strict";
import { test } from "node:test";
import { upstreamRooms } from "./upstream-rooms.ts";
const historicalRooms = upstreamRooms();

import { wrapLines } from "@runic/kit/chatbox";
import { allocateStages, checkWorldContent, CONTENT_RULES, known, lockIssues, type RoomFacts } from "../src/content/check.ts";
import { emptyWorld } from "../src/content/load.ts";
import { checkSlugWithContent } from "../src/content/run.ts";
import type { Quest, World, WorldManifest } from "../src/content/types.ts";
import { checkSlug, Library } from "../src/room.ts";

const MANIFEST: WorldManifest = { schema: 1, format: 2, skills: { strength: { name: "Strength", runic: "Strength" } }, hooks: ["bell"], limits: { nodesPerScript: 4, opsPerObject: 2, npcsPerRoom: 1 } };
const quest = (id: string, steps: string[]): Quest => ({ schema: 1, id, name: id, startHint: "x", steps: steps.map((s) => ({ id: s, journal: [] })), done: { journal: [] }, rewards: {} });
const world = (q: Quest[] = []): World => ({ ...emptyWorld(), manifest: MANIFEST, quests: new Map(q.map((x) => [x.id, x])) });

test("the rule ids are the §9.1 table (with B2's quest-complete) and B2's transcript", () => {
    assert.equal(CONTENT_RULES.length, 22);
    for (const r of ["quest-complete", "transcript"]) assert.ok((CONTENT_RULES as readonly string[]).includes(r));
});

test("wrapLines wraps at 48 characters on word boundaries and newlines, as the chatbox does", () => {
    assert.deepEqual(wrapLines("short"), ["short"]);
    const l = wrapLines("You found it! The Spring only fills that cup for someone it knows. Light a candle at the Grey Window first.");
    assert.ok(l.every((x) => x.length <= 48));
    assert.equal(l.join(" "), "You found it! The Spring only fills that cup for someone it knows. Light a candle at the Grey Window first.");
    assert.deepEqual(wrapLines("x".repeat(50)), ["x".repeat(50)]);
    assert.deepEqual(wrapLines("one\ntwo"), ["one", "two"]);
});

test("known: what a condition proves carried", () => {
    assert.deepEqual(known({ has: "key" }, true), ["key"]);
    assert.deepEqual(known({ not: { has: "key" } }, false), ["key"]);
    assert.deepEqual(known({ any: [{ has: "a" }, { has: "b" }] }, true), []);
    assert.deepEqual(known({ all: [{ has: "a" }, { flag: "f.g" }, { has: "b" }] }, true), ["a", "b"]);
});

test("allocateStages: spaced by 10, done after; kept once allocated; inserts take the midpoint; no gap is quest-step", () => {
    const w = world([quest("qq", ["aa", "bb", "cc"])]);
    const first = allocateStages(w, { schema: 1 });
    assert.deepEqual(first.lock.quests, { qq: { stages: { aa: 10, bb: 20, cc: 30 }, done: 40 } });
    assert.ok(first.changed);
    assert.equal(allocateStages(w, first.lock).changed, false);
    const inserted = allocateStages(world([quest("qq", ["aa", "ab", "bb", "cc", "dd"])]), first.lock);
    assert.deepEqual(inserted.lock.quests!.qq, { stages: { aa: 10, ab: 15, bb: 20, cc: 30, dd: 35 }, done: 40 });
    const tight = allocateStages(world([quest("qq", ["aa", "zz", "bb"])]), { schema: 1, quests: { qq: { stages: { aa: 10, bb: 11 }, done: 20 } } });
    assert.deepEqual(tight.issues.map((i) => i.rule), ["quest-step"]);
    const reordered = allocateStages(world([quest("qq", ["bb", "aa"])]), first.lock);
    assert.match(reordered.issues[0].message, /reordered/);
});

test("lockIssues: append-only against main, no shared values", () => {
    const base = { schema: 1 as const, items: { "tin-cup": 31002 }, quests: { qq: { stages: { aa: 10 }, done: 20 } } };
    assert.deepEqual(lockIssues(base, { ...base, items: { "tin-cup": 31002, key: 31003 } }), []);
    assert.deepEqual(lockIssues(base, { ...base, items: { "tin-cup": 31009 } }).map((i) => i.rule), ["ids-lock"]);
    assert.deepEqual(lockIssues(base, { schema: 1, quests: base.quests }).map((i) => i.message), ["items.tin-cup (31002) is in main's lock and was removed; ids are never removed (a retired id stays)"]);
    assert.deepEqual(lockIssues(null, { schema: 1, items: { aa: 5, bb: 5 } }).map((i) => i.rule), ["ids-lock"]);
});

test("checkWorldContent: load issues stop the other rules; behaviour without world.json is reported", () => {
    const facts: RoomFacts = { slug: "rr", size: { w: 5, h: 5 }, placements: [], blocked: new Set(), actions: () => [] };
    const stopped = checkWorldContent({ world: world(), rooms: [], loadIssues: [{ rule: "content-schema", message: "x", at: "y" }] });
    assert.deepEqual(stopped.errors.map((e) => e.rule), ["content-schema"]);
    const noManifest = checkWorldContent({ world: emptyWorld(), rooms: [{ content: { schema: 1, room: "rr", zones: { zz: { x0: 0, y0: 0, x1: 1, y1: 1 } } }, facts }] });
    assert.deepEqual(noManifest.errors.map((e) => e.rule), ["content-schema"]);
});

test("a room with neither content.json nor placement ids gets exactly its room check", () => {
    const lib = new Library();
    for (const slug of ["office", "lobby", "green"]) {
        const plain = checkSlug(slug, { roomsDir: historicalRooms, lib, regionsFile: false, overlaps: false });
        const withContent = checkSlugWithContent(slug, { roomsDir: historicalRooms, lib, regionsFile: false, overlaps: false });
        assert.equal(JSON.stringify(withContent), JSON.stringify(plain), slug);
        assert.equal(withContent.info.content, undefined);
    }
});

test('production requirements, item outputs and XP participate in reference validation', () => {
    const w = world();
    w.dialogue.set('craft-talk', { schema: 1, id: 'craft-talk', start: 'start', nodes: { start: [{ produce: {
        exchange: { give: [{ item: 'missing-item', quantity: 1 }] },
        requires: { flag: 'missing-flag' }, xp: [{ skill: 'missing-skill', amount: 2 }], interval: 1,
    } }] } });
    const result = checkWorldContent({ world: w, rooms: [] });
    for (const term of ['missing-item', 'missing-flag', 'missing-skill', 'timed production'])
        assert.ok(result.errors.some(issue => issue.message.includes(term)), term);
});
