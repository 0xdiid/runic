// Broken fixtures (behaviour spec §11 B1 acceptance): each is the §6.2 example (rooms/hamlet + world/) with one
// mistake, checked in a scratch copy; each must fail with exactly its expected rule id. The first is the spec's
// own fixture, the dangling `flowing`. A second set covers the remaining rules (text, budget, ids-lock as errors;
// the warnings).

import { ROOMS, WORLD } from "./fixtures.ts";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { checkSlugWithContent, type ContentOptions } from "../src/content/run.ts";
import type { IdsLock } from "../src/content/types.ts";
import { Library } from "../src/room.ts";

// parsed JSON the fixtures reach into freely
type Json = any;
type Files = { room: Json; content: Json; maud: Json; world: Json; vars: Json; items: Record<string, Json>; lock: Json };
type Fixture = { name: string; rule: string; mutate: (f: Files) => void; opts?: Partial<ContentOptions> };

const lib = new Library();
const scratch = mkdtempSync(path.join(os.tmpdir(), "content-fixtures-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const read = (p: string): Json => JSON.parse(readFileSync(p, "utf8"));
const LOCK: IdsLock = read(path.join(WORLD, "ids.lock.json"));

/** A scratch rooms/ (hamlet only) and world/ with one mistake; the check result. */
function run(f: Fixture) {
    const dir = path.join(scratch, f.name);
    cpSync(path.join(ROOMS, "hamlet"), path.join(dir, "rooms/hamlet"), { recursive: true });
    cpSync(WORLD, path.join(dir, "world"), { recursive: true });
    const p = {
        room: path.join(dir, "rooms/hamlet/room.json"),
        content: path.join(dir, "rooms/hamlet/content.json"),
        maud: path.join(dir, "world/dialogue/maud.json"),
        world: path.join(dir, "world/world.json"),
        vars: path.join(dir, "world/vars.json"),
        lock: path.join(dir, "world/ids.lock.json"),
    };
    const files: Files = { room: read(p.room), content: read(p.content), maud: read(p.maud), world: read(p.world), vars: read(p.vars), lock: read(p.lock), items: {} };
    for (const id of ["maud-key", "tin-cup", "spring-water"]) files.items[id] = read(path.join(dir, `world/items/${id}.json`));
    // This fixture exercises an isolated hamlet, not the connected game graph.
    files.room.exits = [];
    f.mutate(files);
    for (const k of ["room", "content", "maud", "world", "vars", "lock"] as const) writeFileSync(p[k], JSON.stringify(files[k], null, 2));
    for (const [id, v] of Object.entries(files.items)) writeFileSync(path.join(dir, `world/items/${id}.json`), JSON.stringify(v));
    return checkSlugWithContent("hamlet", { roomsDir: path.join(dir, "rooms"), lib, regionsFile: false, overlaps: false, writeLock: false, lockBase: LOCK, ...f.opts });
}

const chestNodes = (f: Files) => f.content.objects["dwarf-chest"].ops[0].run.nodes;

const BROKEN: Fixture[] = [
    {
        name: "flowing",
        rule: "goto",
        // the spec's fixture as §6.2 first wrote it: a Step[] body that jumps to a node it does not have
        mutate: (f) => (f.content.objects["blue-spring"].ops[0].run = [{ if: { quest: "quiet-spring", done: true }, then: "flowing" }, { message: "You cup your hands under the spout. Nothing comes." }]),
    },
    { name: "unknown-effect", rule: "content-schema", mutate: (f) => chestNodes(f).open[1].do.push({ grant: "tin-cup" }) },
    { name: "unknown-item", rule: "ref", mutate: (f) => (chestNodes(f).open[1].do[0] = { give: "silver-cup" }) },
    { name: "duplicate-placement-id", rule: "placement-id", mutate: (f) => (f.room.placements[1].id = "blue-spring") },
    { name: "label-not-on-menu", rule: "menu", mutate: (f) => (f.content.objects["dwarf-chest"].ops[0].label = "Kick") },
    { name: "maud-in-the-pond", rule: "spawn-tile", mutate: (f) => Object.assign(f.content.npcs.maud, { x: 13, y: 7, wander: 0 }) },
    { name: "zone-outside", rule: "zone", mutate: (f) => (f.content.zones.square.x1 = 25) },
    { name: "stuck-loop", rule: "dead-loop", mutate: (f) => ((f.maud.nodes.bye = [{ say: "Then we'll all stay thirsty." }, { goto: "hint-chest" }]), (f.maud.nodes["hint-chest"] = [{ say: "The Dwarf chest is by the old well." }, { goto: "bye" }])) },
    { name: "long-choice", rule: "choices", mutate: (f) => (f.maud.nodes.intro[1].choose[0].text = "I'll get the cup out for you, and polish it, and bring it back before supper.") },
    { name: "level-120", rule: "skill", mutate: (f) => (chestNodes(f).check[2].if.any[1].level = 120) },
    { name: "unknown-step", rule: "quest-step", mutate: (f) => (f.maud.nodes.hub[2].if.at = "fill-mug") },
    { name: "step-never-reached", rule: "step-reached", mutate: (f) => (chestNodes(f).open[1].do = [{ give: "tin-cup" }]) },
];

test("the broken fixtures are twelve, one per rule", () => {
    assert.equal(BROKEN.length, 12);
    assert.equal(new Set(BROKEN.map((f) => f.rule)).size, 12);
});

for (const f of BROKEN) {
    test(`broken fixture "${f.name}" fails check with ${f.rule}`, () => {
        const r = run(f);
        assert.equal(r.ok, false);
        assert.deepEqual([...new Set(r.errors.map((e) => e.rule))], [f.rule], JSON.stringify(r.errors, null, 1));
    });
}

// `also`: errors the B2 rules add on top (a quest nothing completes cannot be finished, and its transcript no longer replays)
const MORE: Array<Fixture & { level: "error" | "warning"; also?: string[] }> = [
    { name: "long-line", rule: "text", level: "error", mutate: (f) => (chestNodes(f).empty[0].message = `The drawers are empty. ${"So very empty. ".repeat(14)}`) },
    { name: "four-nodes", rule: "budget", level: "error", mutate: (f) => (f.world.limits.nodesPerScript = 4) },
    { name: "lock-renumbered", rule: "ids-lock", level: "error", mutate: (f) => (f.lock.quests["quiet-spring"].stages["find-cup"] = 12) },
    { name: "orphan-node", rule: "unreachable-node", level: "warning", mutate: (f) => (f.maud.nodes.orphan = [{ say: "Nobody hears this." }]) },
    { name: "hand-in-unchecked", rule: "take-ungated", level: "warning", mutate: (f) => f.maud.nodes["hand-in"].shift() },
    { name: "unused-var", rule: "var-use", level: "warning", mutate: (f) => (f.vars.vars["quiet-spring.sang"] = { kind: "flag", note: "never used" }) },
    { name: "droppable-water", rule: "lost-item", level: "warning", mutate: (f) => (f.items["spring-water"].droppable = true) },
    { name: "never-completed", rule: "step-left", level: "warning", also: ["quest-complete", "transcript"], mutate: (f) => (f.maud.nodes["hand-in"][2].do = [{ take: "spring-water" }]) },
    { name: "wordy-say", rule: "text", level: "warning", mutate: (f) => (f.maud.nodes.bye = [{ say: "Then we'll all stay thirsty, and the goats too, and the geese, and the old dog by the door, and nobody will wash for a week, and the cabbages will wilt in the beds, and the miller will grumble." }]) },
];

for (const f of MORE) {
    test(`fixture "${f.name}": ${f.rule} (${f.level})`, () => {
        const r = run(f);
        const list = f.level === "error" ? r.errors : r.warnings;
        assert.deepEqual([...new Set(list.map((e) => e.rule))], [f.rule], JSON.stringify(r, null, 1));
        if (f.level === "warning") assert.deepEqual([...new Set(r.errors.map((e) => e.rule))], f.also ?? []);
    });
}

test("the unbroken copy passes (the harness itself adds no issue)", () => {
    const r = run({ name: "control", rule: "", mutate: () => {} });
    assert.deepEqual([r.errors, r.warnings], [[], []]);
});
