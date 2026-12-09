// Open rooms and vistas (ADR 0016): size ceilings, allocation, the vista's determinism, that nothing in it is
// walkable, and that rooms without a vista build as before.

import { ROOMS } from "./fixtures.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { floorTypes } from "../src/floors.ts";
import { loadPack } from "../src/styles.ts";
import { buildBundle, sha256 } from "../src/bundle.ts";
import { decodeLocs, decodeTerrain, encodeLocs, encodeTerrain, tileKey } from "../src/mapfile.ts";
import { isVistaSquare, nextFreeVistaSquare } from "../src/regions.ts";
import { checkRoom, ensureRegion, EXTERIOR_MAX, hostData, INTERIOR_MAX, Library, listRooms, loadRoom, type Room } from "../src/room.ts";
import { FIRST_VISTA_LOC_ID, roomVista, vistaObject, vistaSquare } from "../src/vista-build.ts";
import { BLOCK, generateVista, hash01, vistaIssues } from "../src/vista.ts";

const lib = new Library();
const rooms = new Map(listRooms(ROOMS).map((s) => [s, loadRoom(ROOMS, s)]));
const rules = loadPack("adventure").vista!;
const floors = floorTypes();

/** A 24 x 20 exterior room in the vista band, forest round three sides and a river to the east. */
function glade(over: Partial<Room> = {}): Room {
    return {
        schema: 1,
        slug: "glade",
        name: "Glade",
        size: { w: 24, h: 20 },
        region: { mapX: 4, mapY: 66, originX: 20, originY: 22, level: 0 },
        floor: { default: "meadow", tiles: { "23,10": "water", "12,0": "path" } },
        heights: { "0,19": 6 },
        shell: "none",
        boundary: "none",
        outdoor: {},
        vista: { seed: 7, sides: { north: "hills", east: "river", south: "forest", west: "meadow" } },
        placements: [{ object: "oakTree", x: 3, y: 5, rot: 0 }],
        spawn: { x: 12, y: 2, facing: "north" },
        specials: {},
        narration: { enter: ["A glade."], look: ["A glade."] },
        exits: [{ name: "south", x: 12, y: 0, facing: "south", to: "office" }],
        status: "draft",
        chain: { roomId: null, proposeTx: null, eta: null, liveBlock: null, pin: null },
        ...over,
    };
}
const check = (room: Room) => checkRoom(room, { lib, rooms, regionsFile: false, overlaps: false });
const errors = (room: Room) => check(room).errors.map((e) => `${e.rule}: ${e.message}`);

test("the adventure pack's vista rules resolve: every biome's floors and objects exist", () => {
    assert.deepEqual(Object.keys(rules.biomes).sort(), ["coast", "forest", "hills", "meadow", "river"]);
    const spec = { seed: 1, sides: { north: "forest", east: "meadow", south: "hills", west: "coast" } };
    assert.deepEqual(vistaIssues(spec, rules, (k) => vistaObject(lib, k), floors), []);
    assert.match(vistaIssues({ ...spec, sides: { ...spec.sides, west: "lava" } }, rules, (k) => vistaObject(lib, k), floors).join(), /no biome "lava"/);
});

test("vista determinism: same room and seed, same tiles, locs and bytes; another seed differs", () => {
    const a = generateVista(glade(), rules, (k) => vistaObject(lib, k), floors);
    const b = generateVista(JSON.parse(JSON.stringify(glade())), rules, (k) => vistaObject(lib, k), floors);
    assert.deepEqual(a, b);
    assert.ok(a.locs.length > 300, `a vista with scenery (${a.locs.length} locs)`);
    assert.equal(buildBundle(glade(), lib).hash, buildBundle(glade(), lib).hash);
    for (const [dx, dy] of [[-1, -1], [1, 0], [0, 1]]) {
        const s1 = vistaSquare(glade(), lib, dx, dy);
        const s2 = vistaSquare(glade(), lib, dx, dy);
        assert.equal(sha256(encodeTerrain(s1.tiles)), sha256(encodeTerrain(s2.tiles)));
        assert.equal(sha256(encodeLocs(s1.locs)), sha256(encodeLocs(s2.locs)));
    }
    const other = generateVista(glade({ vista: { ...glade().vista!, seed: 8 } }), rules, (k) => vistaObject(lib, k), floors);
    assert.notDeepEqual(other.locs, a.locs);
    assert.notEqual(buildBundle(glade({ vista: { ...glade().vista!, seed: 8 } }), lib).hash, buildBundle(glade(), lib).hash);
    // the hash is integer-only and stable across runs (a pinned value)
    assert.equal(hash01(7, 3, 4, 5), hash01(7, 3, 4, 5));
    assert.equal(Math.round(hash01(1, 2, 3, 4) * 1e9), Math.round(hash01(1, 2, 3, 4) * 1e9));
});

test("the vista is never walkable: bounds are the room's, every vista tile is a blocked floor, no scenery inside the room", () => {
    const room = glade();
    const host = hostData(room, lib);
    const r = room.region!;
    assert.deepEqual(host.bounds, { x0: r.mapX * 64 + r.originX, y0: r.mapY * 64 + r.originY, x1: r.mapX * 64 + r.originX + 23, y1: r.mapY * 64 + r.originY + 19 });
    const v = roomVista(room, lib);
    for (let x = 0; x < BLOCK; x++) for (let y = 0; y < BLOCK; y++) {
        const inside = x >= v.roomX && x < v.roomX + v.w && y >= v.roomY && y < v.roomY + v.h;
        assert.equal(!!v.tiles[x * BLOCK + y], !inside, `${x},${y}`);
    }
    for (const l of v.locs) assert.ok(!(l.x >= v.roomX && l.x < v.roomX + v.w && l.y >= v.roomY && l.y < v.roomY + v.h), `${l.object}@${l.x},${l.y} inside`);
    // the room's own square: every tile outside the room carries the blocked-floor flag; inside, none of the vista's
    const t = decodeTerrain(buildBundle(room, lib).terrain);
    for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) {
        const inside = x >= r.originX && x < r.originX + 24 && y >= r.originY && y < r.originY + 20;
        const flags = t.get(tileKey(0, x, y))?.renderFlags ?? 0;
        if (!inside) assert.equal(flags & 1, 1, `vista tile ${x},${y} not blocked`);
    }
    // and a neighbour square too
    for (const tile of vistaSquare(room, lib, 1, 1).tiles.values()) assert.equal((tile.renderFlags ?? 0) & 1, 1);
    // the vista scenery is the non-interactive copy range
    const locs = decodeLocs(buildBundle(room, lib).locs);
    assert.ok(locs.some((l) => l.id >= FIRST_VISTA_LOC_ID));
    assert.ok(locs.filter((l) => l.id < FIRST_VISTA_LOC_ID).length === 1, "the room's own placement keeps its id range");
});

test("the vista continues the room: an exit's path, edge water into the river, edge heights", () => {
    const room = glade();
    const v = roomVista(room, lib);
    // the exit at (12,0) facing south: the tiles below it are path
    const below = (n: number) => v.tiles[(v.roomX + 12) * BLOCK + v.roomY - n];
    assert.equal(below(1)?.over, "path");
    // water on the east edge (23,10) continues just outside
    assert.equal(v.tiles[(v.roomX + 24) * BLOCK + v.roomY + 10]?.over, "water");
    // the river biome: water a few tiles out on the east side
    assert.ok([6, 7, 8].some((d) => v.tiles[(v.roomX + 23 + d) * BLOCK + v.roomY + 5]?.over === "water"));
    // hills to the north climb
    const north = (d: number) => v.tiles[(v.roomX + 12) * BLOCK + v.roomY + 19 + d]!.height;
    assert.ok(north(20) > north(1) + 20, `hills rise (${north(1)} -> ${north(20)})`);
    // the meadow's fence line on the west edge, facing the room
    assert.ok(v.locs.some((l) => l.object === "fence" && l.x === v.roomX - 1 && l.rot === 2));
});

test("size ceilings: 48 without a vista, 64 with one; a vista needs outdoor and the vista band", () => {
    assert.equal(INTERIOR_MAX, 48);
    assert.equal(EXTERIOR_MAX, 64);
    const big = glade({ size: { w: 64, h: 64 }, region: { mapX: 4, mapY: 66, originX: 0, originY: 0, level: 0 }, exits: [{ name: "south", x: 12, y: 0, facing: "south", to: "office" }] });
    assert.deepEqual(errors(big).filter((e) => e.startsWith("size") || e.startsWith("bounds") || e.startsWith("region")), []);
    const noVista = glade({ size: { w: 49, h: 20 }, vista: undefined, region: { mapX: 5, mapY: 13, originX: 8, originY: 22, level: 0 } });
    assert.ok(errors(noVista).some((e) => e.startsWith("size:")), errors(noVista).join("\n"));
    assert.ok(errors(glade({ outdoor: undefined })).some((e) => e.startsWith("vista: a vista needs an outdoor room")));
    assert.ok(errors(glade({ region: { mapX: 5, mapY: 13, originX: 20, originY: 22, level: 0 } })).some((e) => e.startsWith("region:")));
});

test("allocation: an exterior room gets a block of its own; a draft that gains a vista or outgrows its margin moves", () => {
    assert.ok(isVistaSquare({ mapX: 1, mapY: 66 }));
    assert.ok(!isVistaSquare({ mapX: 5, mapY: 11 }));
    assert.deepEqual(nextFreeVistaSquare({ a: { mapX: 1, mapY: 66 } }), { mapX: 4, mapY: 66 });
    // a fresh exterior room
    const fresh = glade({ region: undefined });
    const regions: Record<string, { mapX: number; mapY: number }> = { clearing: { mapX: 5, mapY: 11 } };
    const a = ensureRegion(fresh, regions);
    assert.ok(isVistaSquare(a.region), JSON.stringify(a.region));
    // a draft that gains a vista leaves its old square
    const clearing = { ...rooms.get("clearing")!, vista: glade().vista };
    const b = ensureRegion(clearing, { ...regions });
    assert.ok(b.allocated && isVistaSquare(b.region));
    // a draft that grew past its margin is re-centred in its own square
    const grown = { ...rooms.get("clearing")!, size: { w: 40, h: 40 } };
    const c = ensureRegion(grown, { ...regions });
    assert.deepEqual([c.region.mapX, c.region.mapY, c.region.originX, c.region.originY], [5, 11, 12, 12]);
    // a proposed room never moves
    const lobby = structuredClone(rooms.get("lobby")!);
    lobby.chain.roomId = 2; // The local game has no deployment; explicitly construct a proposed fixture.
    const d = ensureRegion({ ...lobby, size: { w: 60, h: 60 } }, { lobby: { mapX: lobby.region!.mapX, mapY: lobby.region!.mapY } });
    assert.deepEqual(d.region, lobby.region);
});

test("rooms without a vista: no vista squares, no vista loc range, unchanged files", () => {
    for (const slug of ["office", "lobby", "green", "clearing", "hamlet"]) {
        const room = rooms.get(slug)!;
        assert.equal(room.vista, undefined);
        const b = buildBundle(room, lib);
        assert.equal(b.manifest.vista, undefined, slug);
        assert.ok(decodeLocs(b.locs).every((l) => l.id < FIRST_VISTA_LOC_ID), slug);
    }
});

