import { ROOMS } from "./fixtures.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildBundle, bundleHash, floorIds, parsePin, pinOf, verifyBundleDir, writeBundle } from "../src/bundle.ts";
import { Shape } from "../src/loc.ts";
import { centredOrigin, nextFreeSquare, readRegions, type Regions } from "../src/regions.ts";
import { MAX_HEIGHT_STEP, SAY_MAX, SLUG_RE, SPECIAL_KEY_RE } from "../src/room-model.ts";
import { checkRoom, checkSlug, ensureRegion, hostData, Library, listRooms, loadRoom, resolvePlacements, roomStatus, SCHEMA_FILE, serializeRoom, validateRoomShape, type Room } from "../src/room.ts";
import { validateSchema } from "../src/schema.ts";

const lib = new Library();
const rooms = new Map(listRooms(ROOMS).map((s) => [s, loadRoom(ROOMS, s)]));
const office = rooms.get("office")!;
// The original office room, byte for byte.
// Keep archival-cache checks independent of the playable Runic adaptation.
const upstreamOffice: Room = JSON.parse(readFileSync(new URL("./fixtures/office-upstream.json", import.meta.url), "utf8"));

/** An 8 x 8 room with a drywall shell and nothing else, region allocated, exits to the office. */
function tiny(over: Partial<Room> = {}): Room {
    return {
        schema: 1,
        slug: "tiny",
        name: "Tiny",
        size: { w: 8, h: 8 },
        region: { mapX: 7, mapY: 5, originX: 28, originY: 28, level: 0 },
        floor: { default: "carpet" },
        shell: "drywall",
        placements: [{ object: "desk", x: 3, y: 5, rot: 0 }],
        spawn: { x: 4, y: 2, facing: "north" },
        specials: { desk: { x: 3, y: 5, say: "A desk." } },
        narration: { enter: ["A tiny room."], look: ["A tiny room."] },
        exits: [{ name: "south", x: 4, y: 0, facing: "south", to: "office" }],
        status: "draft",
        chain: { roomId: null, proposeTx: null, eta: null, liveBlock: null, pin: null },
        ...over,
    };
}
const check = (room: Room) => checkRoom(room, { lib, rooms, regionsFile: false, overlaps: false });
const rules = (room: Room) => check(room).errors.map((e) => e.rule);

// ---------------------------------------------------------------- schema

test("the schema interpreter: types, const, enum, required, additionalProperties, patterns, ranges, nullable unions", () => {
    const s = { type: "object", additionalProperties: false, required: ["a"], properties: { a: { type: "integer", minimum: 1 }, b: { type: ["string", "null"], pattern: "^x" }, c: { enum: ["p", "q"] }, d: { const: 1 }, e: { type: "array", items: { type: "string" }, maxItems: 1 } }, patternProperties: { "^z": { type: "boolean" } } };
    assert.deepEqual(validateSchema(s, { a: 1, b: null, c: "p", d: 1, e: ["s"], zz: true }), []);
    const bad = validateSchema(s, { a: 0.5, b: "y", c: "r", d: 2, e: ["s", "t"], zz: 1, other: 1 });
    assert.deepEqual(bad.map((i) => i.path).sort(), ["$.a", "$.b", "$.c", "$.d", "$.e", "$.other", "$.zz"]);
    assert.deepEqual(validateSchema(s, {}), [{ path: "$", message: 'missing required property "a"' }]);
    assert.throws(() => validateSchema({ type: "object", oneOf: [] }, {}), /not supported/);
});

test("room-model.ts limits are the schema's", () => {
    const schema = JSON.parse(readFileSync(SCHEMA_FILE, "utf8"));
    const [specialKey, special] = Object.entries(schema.properties.specials.patternProperties)[0] as [string, any];
    assert.equal(schema.properties.slug.pattern, SLUG_RE.source);
    assert.equal(specialKey, SPECIAL_KEY_RE.source);
    assert.equal(special.properties.say.maxLength, SAY_MAX);
    assert.equal((Object.values(schema.properties.heights.patternProperties)[0] as any).maximum, MAX_HEIGHT_STEP);
});

test("room.schema.json accepts every committed room file and rejects the usual mistakes", () => {
    for (const [slug, room] of rooms) assert.deepEqual(validateRoomShape(room), [], slug);
    const base = JSON.parse(JSON.stringify(office)) as Record<string, unknown>;
    const issues = (mut: (r: Record<string, any>) => void) => {
        const r = JSON.parse(JSON.stringify(base));
        mut(r);
        return validateRoomShape(r).map((i) => i.path);
    };
    assert.deepEqual(issues((r) => delete r.spawn), ["$"]);
    assert.deepEqual(issues((r) => (r.slug = "The Office")), ["$.slug"]);
    assert.deepEqual(issues((r) => (r.placements[0].rot = 4)), ["$.placements[0].rot"]);
    assert.deepEqual(issues((r) => (r.placements[0].rotation = 1)), ["$.placements[0].rotation"]);
    assert.deepEqual(issues((r) => (r.size.w = 65)), ["$.size.w"], "the schema allows 64 (an exterior room); check holds a room without a vista to 48");
    assert.deepEqual(issues((r) => (r.status = "live")), ["$.status"]);
    assert.deepEqual(issues((r) => (r.chain.pin = "ipfs://x")), ["$.chain.pin"]);
    assert.deepEqual(issues((r) => (r.chain.pin = pinOf("office", "a".repeat(64), "osrs.anchor=1,2,0;osrs.bounds=1,2,3,4"))), []);
    assert.deepEqual(issues((r) => (r.specials.door.tiles = [{ x: 1 }])), ["$.specials.door.tiles[0]"]);
    assert.deepEqual(issues((r) => (r.floor.tiles = { "3,4": "tile-white", "a,b": "x" })), ["$.floor.tiles.a,b"]);
    assert.deepEqual(issues((r) => delete r.region), [], "a fresh draft has no region yet");
    // world format 2 (ADR 0017): placements[].id is optional and additive
    assert.deepEqual(issues((r) => (r.placements[0].id = "front-desk")), []);
    assert.deepEqual(issues((r) => (r.placements[0].id = "Front desk")), ["$.placements[0].id"]);
    assert.deepEqual(issues((r) => (r.placements[0].id = "x")), ["$.placements[0].id"], "an id is 2..48 characters");
});

test("serializeRoom writes a stable, compact file that parses back to the same value", () => {
    for (const room of rooms.values()) {
        const text = serializeRoom(room);
        assert.deepEqual(JSON.parse(text), room);
        assert.equal(serializeRoom(JSON.parse(text)), text);
        const placementLines = text.split('\n').filter(line => /^ {4}\{"object":/.test(line));
        assert.equal(placementLines.length, room.placements.length, "one placement per line, including named placements");
        assert.ok(text.endsWith("}\n"));
    }
    assert.equal(readFileSync(path.join(ROOMS, "office/room.json"), "utf8"), serializeRoom(office), "the committed office file is in canonical form");
});

// ---------------------------------------------------------------- the shell and the geometry

test("the shell fills every perimeter tile without a wall of its own: straight pieces facing out, mitred corners NW/NE/SE/SW", () => {
    const r = tiny();
    const all = resolvePlacements(r, lib);
    const shell = all.filter((p) => p.fromShell);
    assert.equal(shell.length, 8 * 4 - 4);
    assert.ok(shell.every((p) => p.object === "drywall"));
    const at = (x: number, y: number) => shell.find((p) => p.x === x && p.y === y)!;
    assert.deepEqual([at(0, 7).shape, at(0, 7).rot], [Shape.WALL_CORNER, 0], "NW");
    assert.deepEqual([at(7, 7).shape, at(7, 7).rot], [Shape.WALL_CORNER, 1], "NE");
    assert.deepEqual([at(7, 0).shape, at(7, 0).rot], [Shape.WALL_CORNER, 2], "SE");
    assert.deepEqual([at(0, 0).shape, at(0, 0).rot], [Shape.WALL_CORNER, 3], "SW");
    assert.deepEqual([at(0, 3).shape, at(0, 3).rot], [Shape.WALL, 0], "west side");
    assert.deepEqual([at(3, 7).rot, at(7, 3).rot, at(3, 0).rot], [1, 2, 3]);
    // an explicit wall piece on the perimeter replaces the shell there
    const withWindow = resolvePlacements(tiny({ placements: [{ object: "window", x: 3, y: 7, rot: 1 }] }), lib);
    assert.equal(withWindow.filter((p) => p.x === 3 && p.y === 7).length, 1);
    assert.equal(withWindow.find((p) => p.x === 3 && p.y === 7)!.object, "window");
    // the office declares its whole shell itself, so nothing is added
    assert.equal(resolvePlacements(office, lib).filter((p) => p.fromShell).length, 0);
});

test("check: the rules of spec §4 as machine-readable issues", () => {
    assert.deepEqual(check(tiny()).errors, []);
    assert.deepEqual(rules(tiny({ placements: [{ object: "desk", x: 3, y: 5, rot: 0 }, { object: "fridge", x: 3, y: 5, rot: 0 }] })), ["overlap"], "two solids on one tile");
    assert.deepEqual(rules(tiny({ placements: [{ object: "desk", x: 3, y: 5, rot: 0 }, { object: "papers", x: 3, y: 5, rot: 0 }] })), [], "a non-solid may share a tile");
    assert.deepEqual(rules(tiny({ placements: [{ object: "partition", x: 3, y: 3, rot: 0 }, { object: "glassWall", x: 3, y: 3, rot: 1 }], specials: {} })), ["overlap"], "two walls on one tile");
    assert.deepEqual(rules(tiny({ placements: [{ object: "conferenceTable", x: 6, y: 6, rot: 0 }], specials: {} })), ["bounds", "bounds"], "a 2 x 3 footprint out of the room (two tiles past the north wall)");
    assert.deepEqual(rules(tiny({ placements: [{ object: "sofa", x: 3, y: 3, rot: 0 }], specials: {} })), ["object"]);
    assert.deepEqual(rules(tiny({ placements: [{ object: "desk", x: 3, y: 3, rot: 0, shape: 0 }], specials: {} })), ["object"], "a shape the object lacks");
    const deskShell = rules(tiny({ shell: "desk" }));
    assert.ok(deskShell.length >= 1 && deskShell.every((r) => r === "object"), "the shell must be a wall (and every shell tile then lacks the wall shape)");
    assert.deepEqual(rules(tiny({ floor: { default: "lava" } })), ["floor"]);
    assert.deepEqual(rules(tiny({ floor: { default: "carpet", tiles: { "9,9": "carpet", "1,1": "marble" } } })), ["bounds", "floor"]);
    assert.deepEqual(rules(tiny({ spawn: { x: 3, y: 5, facing: "north" } })), ["spawn"], "spawn under the desk");
    assert.deepEqual(rules(tiny({ specials: { thing: { x: 4, y: 4, say: "Nothing here." } } })), ["special"], "a special must sit on a placed object");
    assert.deepEqual(rules(tiny({ exits: [{ name: "x", x: 4, y: 4, facing: "south", to: "office" }] })), ["exit"], "exits sit on the shell");
    assert.deepEqual(rules(tiny({ exits: [{ name: "x", x: 4, y: 0, facing: "north", to: "office" }] })), ["exit"], "facing must match the side");
    assert.deepEqual(rules(tiny({ exits: [{ name: "x", x: 0, y: 0, facing: "west", to: "office" }] })), [], "a corner is on two sides");
    assert.deepEqual(rules(tiny({ exits: [{ name: "x", x: 4, y: 0, facing: "south", to: "atrium" }] })), ["exit"], "the destination must be a room");
    assert.deepEqual(rules(tiny({ exits: [{ name: "x", x: 4, y: 0, facing: "south", to: "tiny" }] })), ["exit"]);
    const toDraft = check(tiny({ exits: [{ name: "x", x: 4, y: 0, facing: "south", to: "green", back: "north" }] }));
    assert.deepEqual(toDraft.errors, []);
    assert.deepEqual(toDraft.warnings.map((w) => w.rule), ["exit", "exit"], "a draft destination and a missing return exit are warnings");
    assert.deepEqual(rules(tiny({ region: { mapX: 7, mapY: 5, originX: 4, originY: 28, level: 0 } })), ["bounds"], "the 8-tile margin");
    const noRegion = check(tiny({ region: undefined }));
    assert.deepEqual(noRegion.errors.map((e) => e.rule), ["region"]);
    // reachability: partitions on all four sides of (3,3) (a corner piece closes N and E of its tile, the
    // neighbours' pieces close the other two); the shell's own tiles stay walkable, walls are edges
    const box: Room["placements"] = [
        { object: "partition", x: 3, y: 3, rot: 1, shape: Shape.WALL_CORNER },
        { object: "partition", x: 3, y: 2, rot: 1 },
        { object: "partition", x: 2, y: 3, rot: 2 },
    ];
    const enclosed = check(tiny({ placements: box, specials: {} }));
    assert.deepEqual(enclosed.errors.map((e) => e.rule), ["reachability"]);
    assert.match(enclosed.errors[0].message, /1 free tile\(s\) .* 3,3/);
    assert.deepEqual(check(tiny({ placements: box, specials: {}, unreachableOk: ["3,3"] })).errors, []);
    assert.deepEqual(check(tiny({ placements: box.slice(0, 2), specials: {} })).errors, [], "one side open: reachable");
    assert.deepEqual(check(tiny({ unreachableOk: ["5,5"] })).warnings.map((w) => w.rule), ["reachability"], "a reachable tile listed as unreachableOk");
    // decoration on a tile without a wall is a warning
    assert.deepEqual(check(tiny({ placements: [{ object: "clock", x: 4, y: 4, rot: 0 }], specials: {} })).warnings.map((w) => w.rule), ["decoration"]);
    const c = check(tiny());
    assert.equal(c.info.placements, 29);
    assert.equal(c.info.shellPlacements, 28);
    assert.equal(c.info.blocked, 1);
    assert.equal(c.info.walls, 28);
    assert.equal(c.info.freeTiles, 63);
    assert.equal(c.info.status, "draft");
    assert.equal(c.info.hints, "osrs.anchor=480,350,0;osrs.bounds=476,348,483,355");
});

test("status derives from the chain fields", () => {
    assert.equal(roomStatus(tiny()), "draft");
    assert.equal(roomStatus(tiny({ status: "review" })), "review");
    assert.equal(roomStatus(tiny({ chain: { roomId: 2, proposeTx: null, eta: null, liveBlock: null, pin: null } })), "proposed");
    assert.equal(roomStatus(office), "live");
});

// ---------------------------------------------------------------- regions

test("region allocation: every other square from (5,5), never reused, bounds centred", () => {
    const regions: Regions = { office: { mapX: 5, mapY: 5 } };
    assert.deepEqual(nextFreeSquare(regions), { mapX: 5, mapY: 7 });
    regions.a = { mapX: 5, mapY: 7 };
    assert.deepEqual(nextFreeSquare(regions), { mapX: 5, mapY: 9 });
    for (let y = 9; y <= 63; y += 2) regions[`r${y}`] = { mapX: 5, mapY: y };
    assert.deepEqual(nextFreeSquare(regions), { mapX: 7, mapY: 5 });
    assert.deepEqual(centredOrigin(16, 16), { originX: 24, originY: 24 });
    assert.deepEqual(centredOrigin(12, 10), { originX: 26, originY: 27 });
    const fresh = tiny({ slug: "fresh", region: undefined });
    const got = ensureRegion(fresh, regions);
    assert.ok(got.allocated);
    assert.deepEqual(got.region, { mapX: 7, mapY: 5, originX: 28, originY: 28, level: 0 });
    assert.deepEqual(regions.fresh, { mapX: 7, mapY: 5 });
    // a file claiming another room's square
    const clash = ensureRegion(tiny({ slug: "clash", region: { mapX: 5, mapY: 5, originX: 24, originY: 24, level: 0 } }), regions);
    assert.equal(clash.issues.length, 1);
    assert.match(clash.issues[0].message, /allocated to "office"/);
    // the committed list matches the committed files
    const committed = readRegions(path.join(ROOMS, "regions.json"));
    for (const [slug, room] of rooms) assert.deepEqual(committed[slug], { mapX: room.region!.mapX, mapY: room.region!.mapY }, slug);
});

test("checkSlug allocates a region for a new slug and writes room.json and regions.json once", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "rooms-"));
    try {
        mkdirSync(path.join(dir, "fresh"));
        writeFileSync(path.join(dir, "fresh/room.json"), serializeRoom(tiny({ slug: "fresh", region: undefined, exits: [] })));
        writeFileSync(path.join(dir, "regions.json"), JSON.stringify({ office: { mapX: 5, mapY: 5 } }));
        const c = checkSlug("fresh", { roomsDir: dir, lib, overlaps: false });
        assert.ok(c.ok, JSON.stringify(c.errors));
        assert.deepEqual(c.info.region, { mapX: 5, mapY: 7, originX: 28, originY: 28, level: 0 });
        const written = loadRoom(dir, "fresh");
        assert.deepEqual(written.region, c.info.region);
        assert.deepEqual(readRegions(path.join(dir, "regions.json")), { fresh: { mapX: 5, mapY: 7 }, office: { mapX: 5, mapY: 5 } });
        const again = checkSlug("fresh", { roomsDir: dir, lib, overlaps: false });
        assert.deepEqual(again.info.region, c.info.region);
        assert.equal(readFileSync(path.join(dir, "fresh/room.json"), "utf8"), serializeRoom(written));
        // a broken file reports schema errors instead of throwing
        writeFileSync(path.join(dir, "fresh/room.json"), "{ \"schema\": 2 }");
        const broken = checkSlug("fresh", { roomsDir: dir, lib });
        assert.ok(!broken.ok && broken.errors.every((e) => e.rule === "schema"));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ---------------------------------------------------------------- bundles

test("bundle hashes are deterministic, cover every file, and the pin parses back", () => {
    const a = buildBundle(office, lib);
    const b = buildBundle(loadRoom(ROOMS, "office"), new Library());
    assert.equal(a.hash, b.hash);
    assert.equal(a.pin, b.pin);
    assert.deepEqual(Object.keys(a.manifest.files).sort(), ["host.json", "locs.bin", "room.json", "terrain.bin"]);
    assert.equal(a.hash, bundleHash(Object.values(a.manifest.files).map((f) => f.sha256)));
    assert.equal(bundleHash(["b", "a"]), bundleHash(["a", "b"]));
    assert.match(a.pin, /^mvd:room\/office#sha256=[0-9a-f]{64};osrs\.anchor=352,348,0;osrs\.bounds=344,344,359,359$/);
    const p = parsePin(a.pin)!;
    assert.deepEqual(p, { slug: "office", hash: a.hash, anchor: { x: 352, y: 348, level: 0 }, bounds: { x0: 344, y0: 344, x1: 359, y1: 359 } });
    assert.equal(parsePin("osrs.anchor=352,348,0;osrs.bounds=344,344,359,359"), undefined, "the live room 1 uri is not a pin");
    assert.equal(parsePin("mvd:room/office#sha256=xyz"), undefined);
    // a different room, a different hash; the same room with one tile moved, a different hash
    assert.notEqual(buildBundle(rooms.get("green")!, lib).hash, a.hash);
    const moved = JSON.parse(JSON.stringify(office)) as Room;
    moved.placements.find((pl) => pl.object === "papers")!.x = 10;
    assert.notEqual(buildBundle(moved, lib).hash, a.hash);
    // workflow fields are not part of the bundle
    const relabelled = { ...office, status: "draft" as const, notes: "x", chain: { ...office.chain, pin: a.pin } };
    assert.equal(buildBundle(relabelled, lib).hash, a.hash);
    // the written directory verifies and is idempotent
    const out = mkdtempSync(path.join(os.tmpdir(), "bundle-"));
    try {
        const dir = writeBundle(out, a);
        assert.equal(dir, path.join(out, "office", a.hash));
        assert.equal(writeBundle(out, a), dir);
        const m = verifyBundleDir(dir);
        assert.equal(m.pin, a.pin);
        assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "host.json"), "utf8")), a.host);
        const built = JSON.parse(readFileSync(path.join(dir, "room.json"), "utf8"));
        assert.equal(built.status, undefined);
        assert.equal(built.chain, undefined);
        assert.equal(built.placements.length, 196);
        writeFileSync(path.join(dir, "host.json"), "{}");
        assert.throws(() => verifyBundleDir(dir), /host\.json: sha256/);
    } finally {
        rmSync(out, { recursive: true, force: true });
    }
});

test("floor ids follow the library order after the stock cache's last ids", () => {
    // the prologue's three keep their ids; the outdoor ones are appended per kind
    assert.deepEqual(floorIds(), { carpet: 627, dusk: 233, grass: 628, meadow: 234, dirt: 235, sand: 236, mud: 237, stone: 629, cobble: 630, wood: 631, path: 632, water: 633 });
});

// ---------------------------------------------------------------- the office

test("the integrated office preserves its inventory and opens chair tiles for desk inspection", () => {
    const d = hostData(office, lib);
    assert.deepEqual(d.anchor, { x: 352, y: 348, level: 0 });
    assert.deepEqual(d.bounds, { x0: 344, y0: 344, x1: 359, y1: 359 });
    assert.equal(d.hints, "osrs.anchor=352,348,0;osrs.bounds=344,344,359,359");
    assert.equal(d.blocked.length, 56);
    assert.equal(d.walls.length, 102);
    assert.deepEqual(d.unreachable, ["15,11"]);
    assert.deepEqual(office.unreachableOk, ["15,11"]);
    assert.ok(office.placements.filter(p => p.object === "swivelChair").every(p => p.walkable === true));
    assert.equal(d.specials.filter((s) => s.key === "door").length, 2);
    assert.equal(d.specials.filter((s) => s.key === "window").length, 7);
    const blocked = new Set(d.blocked);
    for (const w of d.specials.filter((s) => s.key === "window")) assert.ok(!blocked.has(`${w.x},${w.y}`), `window over furniture at ${w.x},${w.y}`);
    assert.deepEqual(d.specials.find((s) => s.key === "desk"), { key: "desk", x: 353, y: 347, say: office.specials.desk.say });
    assert.equal(office.placements.length, 196);
    assert.equal(office.placements.filter((p) => p.object === "desk").length, 15);
    for (const key of ["desk", "swivelChair", "partition", "window", "exitDoor", "exitSign", "clock", "waterDispenser", "conferenceTable", "whiteboard", "tvCart", "receptionDesk", "copier", "fax", "fridge", "counter", "roundTable", "vendingMachine", "plant", "light", "papers", "managerDesk", "guestChair", "glassWall", "glassDoor", "filingCabinet"]) {
        assert.ok(office.placements.some((p) => p.object === key), `${key} not placed`);
    }
    const c = checkRoom(office, { lib, rooms, regionsFile: false, overlaps: false });
    assert.ok(c.ok, JSON.stringify(c.errors));
    // On-chain deployment ordering is not a gate for the local Runic story.
    assert.deepEqual(c.warnings.filter(w => w.rule !== "exit"), []);
});

test("the integrated office retains upstream placements except the declared exit and interaction changes", () => {
    const expected = structuredClone(upstreamOffice.placements);
    const northExit = expected.find(p => p.x === 5 && p.y === 15)!;
    assert.equal(northExit.object, "drywall");
    northExit.object = "glassDoor";
    delete northExit.shape;
    for (const placement of expected) {
        if (placement.object === "swivelChair") placement.walkable = true;
        if (placement.object === "fax") placement.id = "echo-fax";
    }
    // The fixture moves three cabinets into reach and assigns incident investigation IDs.
    for (const [object, x, y, id, nextX, nextY] of [
        ["filingCabinet", 0, 7, "incident-maintenance", 1, 7],
        ["whiteboard", 0, 9, "incident-board", 0, 9],
        ["filingCabinet", 3, 15, "incident-attendance", 3, 14],
        ["filingCabinet", 15, 11, "incident-orders", 14, 8],
    ] as const) {
        const placement = expected.find(p => p.object === object && p.x === x && p.y === y)!;
        Object.assign(placement, { id, x: nextX, y: nextY });
    }
    assert.deepEqual(office.placements, expected);
    assert.deepEqual(office.floor, upstreamOffice.floor);
    assert.deepEqual(office.size, upstreamOffice.size);
    assert.deepEqual(office.region, upstreamOffice.region);
});

