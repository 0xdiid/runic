// World format 2 (ADR 0017, behaviour spec §4): the schema interpreter's new keywords, rooms/schema/content.schema.json
// over each document kind, and the loaders (absent world/ and content.json load as empty; problems are
// content-schema issues, never throws).

import { WORLD } from "./fixtures.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { canonicalJson, contentSchema, loadRoomContent, loadWorld, parseRoomContent, parseWorld, validateDoc } from "../src/content/load.ts";
import { validateDef, validateSchema } from "../src/schema.ts";

test("the schema interpreter: $defs/$ref, anyOf told apart by a required key, min/maxProperties", () => {
    const s = {
        $defs: {
            A: { type: "object", additionalProperties: false, required: ["give"], properties: { give: { type: "string" }, qty: { type: "integer", minimum: 1 } } },
            B: { type: "object", additionalProperties: false, required: ["take"], properties: { take: { type: "string" } } },
            E: { anyOf: [{ $ref: "#/$defs/A" }, { $ref: "#/$defs/B" }] },
            Q: { type: "object", required: ["quest"], minProperties: 2, maxProperties: 2 },
        },
        type: "array",
        items: { $ref: "#/$defs/E" },
    };
    assert.deepEqual(validateSchema(s, [{ give: "x" }, { take: "y" }]), []);
    // the value carries `give`: the issues are A's, not a blanket "matches none"
    assert.deepEqual(validateSchema(s, [{ give: "x", qty: 0 }]), [{ path: "$[0].qty", message: "must be >= 1" }]);
    assert.deepEqual(validateSchema(s, [{ grant: "x" }]), [{ path: "$[0]", message: "matches none of {give} | {take}" }]);
    assert.deepEqual(validateDef(s, "Q", { quest: "a" }), [{ path: "$", message: "must have at least 2 properties" }]);
    assert.deepEqual(validateDef(s, "Q", { quest: "a", at: "b", done: true }), [{ path: "$", message: "must have at most 2 properties" }]);
    assert.throws(() => validateSchema({ $ref: "#/$defs/Nope" }, 1), /does not name a \$defs entry/);
    assert.throws(() => validateSchema({ oneOf: [] }, 1), /keyword "oneOf"/);
});

test("content.schema.json: each document kind, and the mistakes it catches by structure", () => {
    const schema = contentSchema();
    const paths = (kind: Parameters<typeof validateDoc>[0], v: unknown) => validateDoc(kind, v, schema).map((i) => `${i.path} ${i.message}`);
    assert.deepEqual(paths("content", { schema: 1, room: "hamlet" }), []);
    assert.deepEqual(paths("content", { schema: 1, room: "hamlet", objects: { "Dwarf chest": {} } }), ["$.objects.Dwarf chest unknown property"]);
    const op = (run: unknown) => ({ schema: 1, room: "h", objects: { chest: { ops: [{ label: "Open", run }] } } });
    assert.deepEqual(paths("content", op([{ message: "hi" }, { do: [{ give: "tin-cup" }, { stage: "qs", to: "st" }] }])), []);
    assert.deepEqual(paths("content", op({ start: "check", nodes: { check: [{ if: { any: [{ has: "maud-key" }, { skill: "strength", level: 10 }] }, then: "check" }] } })), []);
    assert.deepEqual(paths("content", op({ dialogue: "maud", node: "hub" })), []);
    // a quest condition takes exactly one comparator
    assert.deepEqual(paths("content", op([{ if: { quest: "qs", at: "aa", from: "bb" }, then: "xx" }])), ["$.objects.chest.ops[0].run[0].if must have at most 2 properties"]);
    // an unknown effect is named as such
    assert.deepEqual(paths("content", op([{ do: [{ grant: "x" }] }])), ["$.objects.chest.ops[0].run[0].do[0] matches none of {give} | {take} | {set, to} | {add, by} | {stage, to} | {complete} | {xp, amount} | {swap, to} | {spawn, at} | {call}"]);
    // a step mixing two kinds fails on the extra key of the kind it most resembles
    assert.ok(paths("content", op([{ say: "x", goto: "yy" }])).length > 0);
    assert.deepEqual(paths("world", { schema: 1, format: 2, skills: { prayer: { name: "Prayer", runic: "Prayer", trainable: true } }, hooks: [], limits: { nodesPerScript: 40, opsPerObject: 5, npcsPerRoom: 12 } }), []);
    assert.deepEqual(paths("world", { schema: 1, format: 1, skills: { prayer: { name: "Prayer", runic: "Prayer" } }, hooks: [], limits: { nodesPerScript: 40, opsPerObject: 5, npcsPerRoom: 12 } }), ["$.format must be 2"]);
    assert.deepEqual(paths("item", { schema: 1, id: "tin-cup", name: "Tin cup", examine: "Dented.", model: "tinCup", droppable: false }), []);
    assert.deepEqual(paths("npc", { schema: 1, id: "elder-maud", name: "Elder Maud", examine: "x", look: { base: "humanoid", preset: "old-woman" }, talk: "maud" }), []);
    assert.deepEqual(paths("vars", { schema: 1, vars: { "quiet-spring.prayed": { kind: "flag", note: "x" }, "a.b.c": { kind: "flag", note: "y" } } }), ["$.vars.a.b.c unknown property"]);
    assert.deepEqual(paths("lock", { schema: 1, quests: { "quiet-spring": { stages: { "find-cup": 10 }, done: 40 } } }), []);
    assert.deepEqual(paths("quest", { schema: 1, id: "qs", name: "Q", startHint: "x", steps: [], done: { journal: [] }, rewards: {} }), ["$.steps must have at least 1 items"]);
});

test("loaders: absent world/ and content.json are empty and silent; problems are content-schema issues", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "content-load-"));
    try {
        const none = loadWorld(path.join(tmp, "world"));
        assert.equal(none.world.manifest, null);
        assert.deepEqual(none.issues, []);
        assert.deepEqual(loadRoomContent(tmp, "nowhere"), { content: null, issues: [], exists: false });

        const w = path.join(tmp, "world");
        mkdirSync(path.join(w, "items"), { recursive: true });
        writeFileSync(path.join(w, "items/tin-cup.json"), JSON.stringify({ schema: 1, id: "tin-mug", name: "Tin cup", examine: "x", model: "tinCup" }));
        writeFileSync(path.join(w, "items/broken.json"), "{ not json");
        const got = loadWorld(w);
        assert.deepEqual(got.issues.map((i) => [i.rule, i.at?.split(" ")[0]]), [
            ["content-schema", "world/items/broken.json"],
            ["content-schema", "world/world.json"],
            ["content-schema", "world/items/tin-cup.json"],
        ]);
        assert.match(got.issues[2].message, /does not match the file name "tin-cup"/);

        const p = parseRoomContent("hamlet", { schema: 1, room: "green", dialogue: { aa: { id: "bb", start: "st", nodes: { st: [] } } } }, contentSchema());
        assert.equal(p.content, null);
        assert.deepEqual(p.issues.map((i) => i.at), ["rooms/hamlet/content.json $.room", "rooms/hamlet/content.json $.dialogue.aa.id"]);
        const pw = parseWorld({ world: { label: "world/world.json", value: { schema: 1 } } }, contentSchema());
        assert.equal(pw.world.manifest, null);
        assert.ok(pw.issues.every((i) => i.rule === "content-schema"));
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test("canonicalJson sorts keys at every level and is stable", () => {
    assert.equal(canonicalJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } }), '{\n  "a": {\n    "c": null,\n    "d": [\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n');
});

test("an NPC the Creator saved (look.creator, shading, held, accessories) passes the content schema and the world load", () => {
    const schema = contentSchema();
    const npc = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/creator-saved-npc.json"), "utf8"));
    assert.deepEqual(validateDoc("npc", npc, schema), []);
    // an unknown field of the look is still caught
    assert.deepEqual(validateDoc("npc", { ...npc, look: { ...npc.look, creatorx: 1 } }, schema).map((i) => i.message), ["unknown property"]);
    assert.ok(validateDoc("npc", { ...npc, look: { ...npc.look, shading: "shiny" } }, schema).length > 0);
    // and it loads through the world loader beside the others
    const dir = mkdtempSync(path.join(os.tmpdir(), "creator-npc-"));
    try {
        mkdirSync(path.join(dir, "npcs"), { recursive: true });
        writeFileSync(path.join(dir, "world.json"), readFileSync(path.join(WORLD, "world.json"), "utf8"));
        writeFileSync(path.join(dir, "npcs/acceptance-goblin.json"), JSON.stringify(npc));
        const { world, issues } = loadWorld(dir);
        assert.deepEqual(issues, []);
        assert.ok(world.npcs.has("acceptance-goblin"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('production schema accepts declared batches and rejects unsafe counts, timing and metadata', () => {
    const recipe = { exchange: { take: [{ item: 'raw-wood', quantity: 2 }], give: [{ item: 'wood-seat', quantity: 1 }] },
        requires: { skill: 'crafting', level: 2 }, xp: [{ skill: 'crafting', amount: 3 }], count: 2, interval: 4 };
    const doc = (produce: unknown) => ({ schema: 1, room: 'room', objects: { wheel: { ops: [{ label: 'Make', run: [{ produce }] }] } } });
    assert.deepEqual(validateDoc('content', doc(recipe), contentSchema()), []);
    for (const change of [{ count: 0 }, { count: 1001 }, { interval: -1 }, { interval: 101 },
        { exchange: { give: [{ item: 'wood-seat', quantity: 0 }] } },
        { exchange: { give: [{ item: 'wood-seat', quantity: 1, metadata: { charges: 2 } }] } },
        { xp: [{ skill: 'crafting', amount: -1 }] }]) {
        assert.ok(validateDoc('content', doc({ ...recipe, ...change }), contentSchema()).length > 0);
    }
});

test('shared resource declarations require stable identity and positive respawn ticks', () => {
    const doc = (resource: unknown) => ({ schema: 1, room: 'room', objects: { reeds: { ops: [{ label: 'Gather', run: [
        { produce: { exchange: { give: [{ item: 'reed', quantity: 1 }] }, resource } },
    ] }] } } });
    assert.deepEqual(validateDoc('content', doc({ id: 'fallen-reed', respawn: 20 }), contentSchema()), []);
    for (const resource of [{ id: 'fallen-reed', respawn: 0 }, { id: 'fallen-reed', respawn: 1.5 }, { respawn: 20 }])
        assert.ok(validateDoc('content', doc(resource), contentSchema()).length);
});
