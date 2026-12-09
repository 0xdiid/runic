// Outdoor rooms: boundary none / partial, outdoor terrain flags and
// ground, cut overlays, heights, blocked floors, per-placement solid / walkable, tall objects.

import { ROOMS } from "./fixtures.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildBundle, floorIds } from "../src/bundle.ts";
import { Shape } from "../src/loc.ts";
import { decodeTerrain, tileKey } from "../src/mapfile.ts";
import { boundaryOf, checkRoom, hostData, Library, listRooms, loadRoom, resolvePlacements, serializeRoom, TALL_PER_ROOM, tallPerRoom, validateRoomShape, type Room } from "../src/room.ts";

const lib = new Library();
const rooms = new Map(listRooms(ROOMS).map((s) => [s, loadRoom(ROOMS, s)]));
const ids = floorIds();

/** A 10 x 8 open-air field with one tree, region allocated, an exit to the office on its south edge. */
function field(over: Partial<Room> = {}): Room {
    return {
        schema: 1,
        slug: "field",
        name: "Field",
        size: { w: 10, h: 8 },
        region: { mapX: 9, mapY: 5, originX: 27, originY: 28, level: 0 },
        floor: { default: "meadow" },
        shell: "none",
        boundary: "none",
        outdoor: {},
        placements: [{ object: "oakTree", x: 2, y: 5, rot: 0 }],
        spawn: { x: 5, y: 2, facing: "north" },
        specials: { tree: { x: 2, y: 5, say: "An oak." } },
        narration: { enter: ["A field."], look: ["A field."] },
        exits: [{ name: "south", x: 5, y: 0, facing: "south", to: "office" }],
        status: "draft",
        chain: { roomId: null, proposeTx: null, eta: null, liveBlock: null, pin: null },
        ...over,
    };
}
const check = (room: Room) => checkRoom(room, { lib, rooms, regionsFile: false, overlaps: true });
const errors = (room: Room) => check(room).errors.map((e) => `${e.rule}: ${e.message}`);
const terrainAt = (room: Room, x: number, y: number) => {
    const r = room.region!;
    return decodeTerrain(buildBundle(room, lib).terrain).get(tileKey(r.level, r.originX + x, r.originY + y)) ?? {};
};

test("the schema takes boundary, shellSides, outdoor, heights, floor shapes and placement solid / walkable", () => {
    const room = field({ heights: { "1,1": 12 }, floor: { default: "meadow", tiles: { "3,3": "water" }, shapes: { "3,3": { shape: 4, rot: 1 } } }, outdoor: { sky: "#9db3c4", light: "overcast", ground: "meadow", roofed: ["1,1"] } });
    room.placements.push({ object: "fence", x: 6, y: 6, rot: 1, walkable: true }, { object: "flowers", x: 7, y: 3, rot: 0, solid: false });
    assert.deepEqual(validateRoomShape(room), []);
    assert.deepEqual(JSON.parse(serializeRoom(room)), room, "round trip");
    const bad = (mut: (r: Record<string, any>) => void) => {
        const r = JSON.parse(JSON.stringify(room));
        mut(r);
        return validateRoomShape(r).map((i) => i.path);
    };
    assert.deepEqual(bad((r) => (r.boundary = "fence")), ["$.boundary"]);
    assert.deepEqual(bad((r) => (r.heights["2,2"] = 256)), ["$.heights.2,2"]);
    assert.deepEqual(bad((r) => (r.outdoor.sky = "blue")), ["$.outdoor.sky"]);
    assert.deepEqual(bad((r) => (r.floor.shapes["3,3"].shape = 12)), ["$.floor.shapes.3,3.shape"]);
    assert.deepEqual(bad((r) => (r.placements[1].walkable = "yes")), ["$.placements[1].walkable"]);
});

test("boundary none: no shell is built, the check needs none, and reachability, spawn and exits are still verified", () => {
    const room = field();
    assert.equal(boundaryOf(room), "none");
    assert.equal(boundaryOf({ shell: "none" }), "none", "the editor's open-air rooms (shell \"none\") read as boundary none");
    assert.equal(boundaryOf({ shell: "drywall" }), "walls");
    assert.equal(resolvePlacements(room, lib).filter((p) => p.fromShell).length, 0);
    assert.deepEqual(errors(room), []);
    // exits stay on the edge, facing out
    assert.ok(errors(field({ exits: [{ name: "x", x: 5, y: 3, facing: "south", to: "office" }] })).some((e) => e.startsWith("exit:") && e.includes("room's edge")));
    assert.ok(errors(field({ exits: [{ name: "x", x: 5, y: 0, facing: "north", to: "office" }] })).some((e) => e.startsWith("exit:")));
    // a pond across the field cuts it in two: the north half is unreachable
    const pond: Record<string, string> = {};
    for (let x = 0; x < 10; x++) pond[`${x},4`] = "water";
    const cut = errors(field({ floor: { default: "meadow", tiles: pond } }));
    assert.ok(cut.some((e) => e.startsWith("reachability:")), cut.join("\n"));
    // spawn and exits are not on water
    assert.ok(errors(field({ floor: { default: "meadow", tiles: { "5,2": "water" } } })).some((e) => e.startsWith("spawn:")));
    assert.ok(errors(field({ floor: { default: "meadow", tiles: { "5,0": "water" } } })).some((e) => e.startsWith("exit:")));
    // a wall shell with boundary none is a warning, not built
    const w = check(field({ shell: "drywall" }));
    assert.ok(w.ok && w.warnings.some((x) => x.rule === "boundary"));
});

test("boundary walls still needs a wall shell; partial builds it on its sides only", () => {
    assert.ok(errors(field({ boundary: "walls" })).some((e) => e.includes("needs a wall object as the shell")));
    assert.ok(errors(field({ boundary: "partial", shell: "fence" })).some((e) => e.startsWith("boundary:")), "partial needs shellSides");
    const partial = field({ boundary: "partial", shell: "fence", shellSides: ["north", "west"] });
    const shell = resolvePlacements(partial, lib).filter((p) => p.fromShell);
    // north row (10) + west column (8) - the shared corner (1)
    assert.equal(shell.length, 17);
    assert.equal(shell.filter((p) => p.shape === Shape.WALL_CORNER).length, 1, "only the NW corner joins two walled sides");
    assert.ok(shell.every((p) => p.y === 7 || p.x === 0));
    assert.deepEqual(errors(partial), []);
    // the fence closes its edges: host.json has the wall pieces
    assert.equal(hostData(partial, lib).walls.length, 17);
});

test("solid and walkable: flowers are walked through, a fence gap opens its edge, a placement can block a walkable object", () => {
    const base = field();
    const h0 = hostData(base, lib);
    const flowers = field({ placements: [...base.placements, { object: "flowers", x: 7, y: 2, rot: 0 }] });
    assert.deepEqual(hostData(flowers, lib).blocked, h0.blocked, "flowers do not block");
    assert.deepEqual(errors(flowers), []);
    const blockingFlowers = field({ placements: [...base.placements, { object: "flowers", x: 7, y: 2, rot: 0, walkable: false }] });
    assert.equal(hostData(blockingFlowers, lib).blocked.length, h0.blocked.length + 1);
    // two solid objects may not share a tile; a non-solid one may share with a solid one
    assert.ok(errors(field({ placements: [...base.placements, { object: "rock", x: 2, y: 5, rot: 0 }] })).some((e) => e.startsWith("overlap:")));
    assert.deepEqual(errors(field({ placements: [...base.placements, { object: "rock", x: 2, y: 5, rot: 0, solid: false }] })).filter((e) => e.startsWith("overlap:")), []);
    // a fence across the field with one gap: walls everywhere but the gap
    const fence = Array.from({ length: 10 }, (_, x) => ({ object: "fence", x, y: 4, rot: 3 as const, ...(x === 6 ? { walkable: true } : {}) }));
    const gated = field({ placements: [...base.placements, ...fence] });
    assert.equal(hostData(gated, lib).walls.length, 9);
    assert.deepEqual(errors(gated), [], "the gap keeps the north half reachable");
    const closed = field({ placements: [...base.placements, ...fence.map(({ walkable: _w, ...p }) => p)] });
    assert.ok(errors(closed).some((e) => e.startsWith("reachability:")));
});

test("terrain: outdoor tiles drop the inside flag, the ground runs under overlays and around the room, water is a blocked floor, heights and cut shapes are written", () => {
    const room = field({ floor: { default: "meadow", tiles: { "4,4": "dirt", "5,4": "cobble", "6,4": "water" }, shapes: { "5,4": { shape: 3, rot: 2 } } }, heights: { "1,1": 20 }, outdoor: { roofed: ["8,6"] } });
    assert.deepEqual(errors(room), []);
    assert.deepEqual(terrainAt(room, 0, 0), { underlay: ids.meadow }, "meadow, outdoors: no flags");
    assert.deepEqual(terrainAt(room, 4, 4), { underlay: ids.dirt });
    assert.deepEqual(terrainAt(room, 5, 4), { overlay: ids.cobble, overlayShape: 3, overlayRotation: 2, underlay: ids.meadow });
    assert.deepEqual(terrainAt(room, 6, 4), { overlay: ids.water, overlayShape: 0, overlayRotation: 0, underlay: ids.meadow, renderFlags: 0x1 });
    assert.deepEqual(terrainAt(room, 1, 1), { underlay: ids.meadow, height: 20 });
    assert.deepEqual(terrainAt(room, 8, 6), { underlay: ids.meadow, renderFlags: 0x4 }, "a roofed tile keeps the inside flag");
    assert.deepEqual(terrainAt(room, -3, -3), { underlay: ids.meadow }, "the ground around an outdoor room is its ground, not dusk");
    // host.json: the water tile is blocked, the sky and light ride along
    const host = hostData(room, lib);
    const r = room.region!;
    assert.ok(host.blocked.includes(`${r.mapX * 64 + r.originX + 6},${r.mapY * 64 + r.originY + 4}`));
    assert.deepEqual(host.outdoor, { sky: null, light: "day" });
    // an overlay default: the ground is meadow unless named
    assert.deepEqual(terrainAt(field({ floor: { default: "grass" }, outdoor: { ground: "sand" } }), 0, 0), { overlay: ids.grass, overlayShape: 0, overlayRotation: 0, underlay: ids.sand });
    assert.ok(errors(field({ outdoor: { ground: "cobble" } })).some((e) => e.startsWith("floor:")), "the ground must be an underlay");
    assert.ok(errors(field({ floor: { default: "meadow", shapes: { "2,2": { shape: 1, rot: 0 } } } })).some((e) => e.startsWith("floor:")), "only overlays are cut");
});

test("indoor rooms are unchanged: the prologue rooms' host.json has no outdoor field and every tile keeps the inside flag", () => {
    for (const slug of ["office", "lobby", "green"]) {
        const room = rooms.get(slug)!;
        if (!room.region) continue;
        assert.equal(hostData(room, lib).outdoor, undefined, slug);
        const t = decodeTerrain(buildBundle(room, lib).terrain);
        const r = room.region;
        for (let x = 0; x < room.size.w; x++) for (let y = 0; y < room.size.h; y++) assert.equal(t.get(tileKey(r.level, r.originX + x, r.originY + y))?.renderFlags, 0x4, `${slug} ${x},${y}`);
    }
});

test("the sample clearing passes check with the overlap checker and builds", () => {
    const room = rooms.get("clearing")!;
    const c = checkRoom(room, { lib, rooms, regionsFile: false });
    assert.deepEqual(c.errors, []);
    assert.equal(c.info.shellPlacements, 0);
    const b = buildBundle(room, lib);
    assert.deepEqual(b.host.outdoor, { sky: "#9db3c4", light: "day" });
    assert.equal(b.manifest.library.objects, 32, "the clearing uses the appended objects");
});

test("tall objects: trees pass the height rule; a room holds at most tallPerRoom of them (64, or one per 12 tiles)", () => {
    assert.deepEqual(errors(field({ placements: [{ object: "pineTree", x: 1, y: 6, rot: 0 }], specials: {} })), []);
    const forest: Room["placements"] = [];
    const budget = tallPerRoom({ size: { w: 48, h: 48 } });
    assert.equal(budget, 192);
    assert.equal(tallPerRoom({ size: { w: 16, h: 14 } }), TALL_PER_ROOM);
    for (let x = 0; x < 48 && forest.length <= budget; x += 1) for (let y = 4; y < 48 && forest.length <= budget; y += 1) forest.push({ object: "oakTree", x, y, rot: 0 });
    const big = field({ size: { w: 48, h: 48 }, region: { mapX: 9, mapY: 5, originX: 8, originY: 8, level: 0 }, placements: forest, specials: {}, spawn: { x: 5, y: 1, facing: "north" }, unreachableOk: undefined });
    assert.ok(errors(big).some((e) => e.startsWith("height:")));
});
