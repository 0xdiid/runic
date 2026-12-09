import { describe, expect, it } from "vitest";

import { Shape, type Library } from "./library.ts";
import { collision, exitProblems, footprintTiles, impliedShell, outwardEdges, placementProblems, roomProblems, runTiles, unreachable, wallEdges, wallPlacement } from "./rules.ts";
import { newRoom, type Room } from "./room.ts";

const lib: Library = {
    source: "test",
    floors: [{ key: "carpet", name: "c", rgb: 0, kind: "overlay" }],
    objects: [
        { key: "drywall", name: "Wall", category: "wall", footprint: { w: 1, h: 1 }, shapes: [Shape.WALL, Shape.WALL_CORNER], rotations: [0, 1, 2, 3], solid: true, budget: 40 },
        { key: "glassDoor", name: "Glass door", category: "wall", footprint: { w: 1, h: 1 }, shapes: [Shape.WALL], rotations: [0, 1, 2, 3], solid: false, budget: 40 },
        { key: "clock", name: "Clock", category: "wall-decoration", footprint: { w: 1, h: 1 }, shapes: [Shape.WALL_DECORATION_INSIDE], rotations: [0, 1, 2, 3], solid: true, budget: 40 },
        { key: "desk", name: "Desk", category: "furniture", footprint: { w: 1, h: 1 }, shapes: [Shape.NORMAL], rotations: [0, 1, 2, 3], solid: true, budget: 40 },
        { key: "managerDesk", name: "Big desk", category: "furniture", footprint: { w: 2, h: 1 }, shapes: [Shape.NORMAL], rotations: [0, 1, 2, 3], solid: true, budget: 40 },
        { key: "papers", name: "Papers", category: "furniture", footprint: { w: 1, h: 1 }, shapes: [Shape.NORMAL], rotations: [0, 1, 2, 3], solid: false, budget: 40 },
    ],
};

const room = (): Room => newRoom("t", "T", 8, 6, "carpet", "drywall");

describe("footprints and walls", () => {
    it("rotates a 2x1 footprint and anchors at the south-west tile", () => {
        expect(footprintTiles({ object: "managerDesk", x: 2, y: 3, rot: 0 }, lib)).toEqual([{ x: 2, y: 3 }, { x: 3, y: 3 }]);
        expect(footprintTiles({ object: "managerDesk", x: 2, y: 3, rot: 1 }, lib)).toEqual([{ x: 2, y: 3 }, { x: 2, y: 4 }]);
    });

    it("a corner closes rot and rot+1 (NW, NE, SE, SW)", () => {
        expect(wallEdges({ object: "drywall", x: 0, y: 0, rot: 0, shape: 2 }, lib)).toEqual(["W", "N"]);
        expect(wallEdges({ object: "drywall", x: 0, y: 0, rot: 3, shape: 2 }, lib)).toEqual(["S", "W"]);
        expect(wallEdges({ object: "drywall", x: 0, y: 0, rot: 2 }, lib)).toEqual(["E"]);
        expect(wallEdges({ object: "clock", x: 0, y: 0, rot: 1 }, lib)).toEqual(["N"]);
    });

    it("the implied shell matches cache-build's resolvePlacements and yields to explicit walls", () => {
        const r = room();
        const shell = impliedShell(r, lib);
        expect(shell.length).toBe(2 * 8 + 2 * 6 - 4);
        const nw = shell.find((p) => p.x === 0 && p.y === 5)!;
        expect(nw).toMatchObject({ rot: 0, shape: Shape.WALL_CORNER });
        expect(shell.find((p) => p.x === 7 && p.y === 0)).toMatchObject({ rot: 2, shape: Shape.WALL_CORNER });
        expect(shell.find((p) => p.x === 3 && p.y === 0)).toMatchObject({ rot: 3, shape: Shape.WALL });
        expect(shell.find((p) => p.x === 7 && p.y === 2)).toMatchObject({ rot: 2, shape: Shape.WALL });
        r.placements.push({ object: "glassDoor", x: 3, y: 0, rot: 3 });
        expect(impliedShell(r, lib).some((p) => p.x === 3 && p.y === 0)).toBe(false);
    });

    it("wallPlacement merges an L of the same object into a corner and refuses a duplicate edge", () => {
        const r = room();
        r.placements.push({ object: "drywall", x: 3, y: 3, rot: 0 }); // west
        const n = wallPlacement(r, lib, "drywall", 3, 3, "N");
        expect(n).toEqual({ add: { object: "drywall", x: 3, y: 3, rot: 0, shape: Shape.WALL_CORNER }, remove: 0 });
        const s = wallPlacement(r, lib, "drywall", 3, 3, "S");
        expect(s).toEqual({ add: { object: "drywall", x: 3, y: 3, rot: 3, shape: Shape.WALL_CORNER }, remove: 0 });
        const dup = wallPlacement(r, lib, "drywall", 3, 3, "W");
        expect("level" in dup && dup.level).toBe("error");
        const e = wallPlacement(r, lib, "drywall", 3, 3, "E");
        expect(e).toEqual({ add: { object: "drywall", x: 3, y: 3, rot: 2 } }); // opposite edges: two pieces
        expect("level" in wallPlacement(r, lib, "desk", 1, 1, "W")).toBe(true);
        expect("level" in wallPlacement(r, lib, "drywall", 9, 1, "W")).toBe(true);
    });

    it("runTiles snaps a drag to its longer axis, inclusive", () => {
        expect(runTiles(1, 1, 4, 2)).toEqual([{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }, { x: 4, y: 1 }]);
        expect(runTiles(2, 5, 2, 3)).toEqual([{ x: 2, y: 5 }, { x: 2, y: 4 }, { x: 2, y: 3 }]);
        expect(runTiles(1, 1, 1, 1)).toEqual([{ x: 1, y: 1 }]);
    });
});

describe("placement rules", () => {
    it("solid footprints may not overlap; walkable ones may share a tile", () => {
        const r = room();
        r.placements.push({ object: "desk", x: 2, y: 2, rot: 0 });
        expect(placementProblems(r, lib, { object: "managerDesk", x: 1, y: 2, rot: 0 }).map((p) => p.message)).toEqual(["Big desk overlaps Desk at 2,2"]);
        expect(placementProblems(r, lib, { object: "papers", x: 2, y: 2, rot: 0 })).toEqual([]);
        expect(placementProblems(r, lib, { object: "managerDesk", x: 7, y: 2, rot: 0 }).some((p) => /leaves the room/.test(p.message))).toBe(true);
        expect(placementProblems(r, lib, { object: "nope", x: 1, y: 1, rot: 0 })[0].message).toMatch(/unknown object/);
    });

    it("a decoration wants a wall behind it, the implied shell counts", () => {
        const r = room();
        expect(placementProblems(r, lib, { object: "clock", x: 3, y: 0, rot: 3 })).toEqual([]);
        expect(placementProblems(r, lib, { object: "clock", x: 3, y: 3, rot: 3 }).map((p) => p.level)).toEqual(["warning"]);
    });

    it("collision closes both sides of a wall edge and the walkable door closes nothing", () => {
        const r = room();
        r.placements.push({ object: "drywall", x: 3, y: 3, rot: 0 });
        r.placements.push({ object: "glassDoor", x: 3, y: 0, rot: 3 });
        const c = collision(r, lib);
        expect(c.edges.has("3,3,W")).toBe(true);
        expect(c.edges.has("2,3,E")).toBe(true);
        expect(c.edges.has("3,0,S")).toBe(false);
        expect(c.edges.has("4,0,S")).toBe(true); // shell
    });

    it("unreachable finds the tiles a partition cuts off", () => {
        const r = room();
        // a wall across x = 5 from y 0..5 (west edges of column 5) seals the east part
        for (let y = 0; y < 6; y++) r.placements.push({ object: "drywall", x: 5, y, rot: 0 });
        r.spawn = { x: 1, y: 1, facing: "north" };
        const u = unreachable(r, lib);
        expect(u.length).toBe(3 * 6);
        expect(u).toContain("5,0");
        expect(u).not.toContain("4,0");
        r.unreachableOk = u;
        expect(roomProblems(r, lib, []).some((p) => /unreachable/.test(p.message))).toBe(false);
    });
});

describe("exit rules", () => {
    it("outward edges: sides and corners", () => {
        const r = room();
        expect(outwardEdges(r, 0, 0)).toEqual(["W", "S"]);
        expect(outwardEdges(r, 7, 5)).toEqual(["N", "E"]);
        expect(outwardEdges(r, 3, 0)).toEqual(["S"]);
        expect(outwardEdges(r, 3, 3)).toEqual([]);
    });

    it("an exit must sit on the shell facing out, lead elsewhere, and should name its return", () => {
        const r = room();
        const ok = exitProblems(r, { name: "door", x: 3, y: 0, facing: "south", to: "office", back: "b" }, ["office"]);
        expect(ok).toEqual([]);
        expect(exitProblems(r, { name: "door", x: 3, y: 3, facing: "south", to: "office", back: "b" }, ["office"])[0].message).toMatch(/not on the shell/);
        expect(exitProblems(r, { name: "door", x: 3, y: 0, facing: "north", to: "office", back: "b" }, ["office"])[0].message).toMatch(/faces north/);
        expect(exitProblems(r, { name: "door", x: 3, y: 0, facing: "south", to: "t", back: "b" }, ["office"]).map((p) => p.message)).toEqual([expect.stringMatching(/leads to this room/)]);
        expect(exitProblems(r, { name: "door", x: 3, y: 0, facing: "south", to: "pond" }, ["office"]).map((p) => p.level)).toEqual(["warning", "warning"]);
        expect(exitProblems(r, { name: "", x: 3, y: 0, facing: "south", to: "office", back: "b" }, ["office"])[0].message).toMatch(/no name/);
    });

    it("roomProblems: spawn on a solid object, special off an object, two exits on one tile", () => {
        const r = room();
        r.placements.push({ object: "desk", x: 4, y: 3, rot: 0 });
        r.spawn = { x: 4, y: 3, facing: "north" };
        r.specials = { door: { x: 2, y: 2, say: "x" }, desk: { x: 4, y: 3, say: "y", tiles: [{ x: 1, y: 1 }] } };
        r.exits = [{ name: "a", x: 0, y: 2, facing: "west", to: "office" }, { name: "b", x: 0, y: 2, facing: "west", to: "office" }];
        const msgs = roomProblems(r, lib, ["office"]).map((p) => p.message);
        expect(msgs).toContain("spawn 4,3 is on Desk");
        expect(msgs).toContain('special "door" at 2,2 is not on a placed object');
        expect(msgs).toContain('special "desk" at 1,1 is not on a placed object');
        expect(msgs).toContain("two exits on 0,2");
    });
});

describe("open-air rooms", () => {
    it("a room with shell \"none\" has no implied walls and no shell problem", async () => {
        const { impliedShell, isOpenAir, roomProblems } = await import("./rules.ts");
        const { newRoom } = await import("./room.ts");
        const lib = { objects: [{ key: "drywall", name: "Wall", category: "wall", footprint: { w: 1, h: 1 }, shapes: [0, 2], rotations: [0, 1, 2, 3], solid: true, budget: 40 }], floors: [{ key: "grass", name: "Grass", rgb: 0x4f6b3a, kind: "overlay" as const }], source: "test" };
        const room = { ...newRoom("glade", "The Glade", 6, 5, "grass", "none") };
        expect(isOpenAir(room)).toBe(true);
        expect(impliedShell(room, lib)).toEqual([]);
        expect(roomProblems(room, lib, []).filter((p) => /shell/.test(p.message))).toEqual([]);
        expect(impliedShell({ ...room, shell: "drywall" }, lib).length).toBe(2 * 6 + 2 * 3);
    });
});

describe("outdoor rooms: boundary, walkable, water", () => {
    const olib: Library = {
        source: "test",
        floors: [
            { key: "meadow", name: "Meadow", rgb: 0, kind: "underlay" },
            { key: "path", name: "Path", rgb: 0, kind: "overlay" },
            { key: "water", name: "Water", rgb: 0, kind: "overlay", blocked: true },
        ],
        objects: [
            { key: "fence", name: "Fence", category: "wall", footprint: { w: 1, h: 1 }, shapes: [Shape.WALL, Shape.WALL_CORNER], rotations: [0, 1, 2, 3], solid: true, walkable: false, budget: 60 },
            { key: "flowers", name: "Flowers", category: "nature", footprint: { w: 1, h: 1 }, shapes: [Shape.NORMAL], rotations: [0, 1, 2, 3], solid: false, walkable: true, budget: 100 },
            { key: "rock", name: "Rock", category: "nature", footprint: { w: 1, h: 1 }, shapes: [Shape.NORMAL], rotations: [0, 1, 2, 3], solid: true, walkable: false, budget: 60 },
            { key: "oakTree", name: "Tree", category: "nature", footprint: { w: 1, h: 1 }, shapes: [Shape.NORMAL], rotations: [0, 1, 2, 3], solid: true, walkable: false, height: 400, maxHeight: 480, budget: 80 },
        ],
    };
    const field = (): Room => ({ ...newRoom("f", "F", 6, 5, "meadow", "fence"), boundary: "none" });

    it("boundary none: no shell; partial: the shell on the chosen sides with corners only where two meet", async () => {
        const { impliedShell, isOpenAir, boundaryOf } = await import("./rules.ts");
        expect(isOpenAir(field())).toBe(true);
        expect(impliedShell(field(), olib)).toEqual([]);
        expect(boundaryOf({ shell: "none" })).toBe("none");
        expect(boundaryOf({ shell: "fence" })).toBe("walls");
        const part: Room = { ...field(), boundary: "partial", shellSides: ["north", "west"] };
        const shell = impliedShell(part, olib);
        expect(shell.length).toBe(6 + 5 - 1);
        expect(shell.filter((p) => p.shape === Shape.WALL_CORNER)).toEqual([{ object: "fence", x: 0, y: 4, rot: 0, shape: Shape.WALL_CORNER }]);
        // the south-west corner of a west-only wall is a straight piece facing west
        expect(shell.find((p) => p.x === 0 && p.y === 0)).toEqual({ object: "fence", x: 0, y: 0, rot: 0, shape: Shape.WALL });
        expect(roomProblems({ ...field(), boundary: "partial" }, olib, []).map((p) => p.message)).toContain("some sides walled, but no side is chosen");
    });

    it("walkable follows the placement, then the object; solid decides what may share a tile", async () => {
        const { blockedTiles } = await import("./rules.ts");
        const r = field();
        r.placements = [
            { object: "flowers", x: 1, y: 1, rot: 0 },
            { object: "rock", x: 2, y: 1, rot: 0 },
            { object: "rock", x: 3, y: 1, rot: 0, walkable: true },
            { object: "fence", x: 4, y: 2, rot: 2 },
            { object: "fence", x: 4, y: 3, rot: 2, walkable: true },
        ];
        const b = blockedTiles(r, olib);
        expect(b.has("1,1")).toBe(false);
        expect(b.get("2,1")).toBe("Rock");
        expect(b.has("3,1")).toBe(false);
        const c = collision(r, olib);
        expect(c.edges.has("4,2,E")).toBe(true);
        expect(c.edges.has("4,3,E")).toBe(false);
        // a second solid on a solid rock's tile is refused; flowers (not solid) may share
        expect(placementProblems(r, olib, { object: "rock", x: 2, y: 1, rot: 0 }).some((p) => p.level === "error")).toBe(true);
        expect(placementProblems(r, olib, { object: "rock", x: 1, y: 1, rot: 0 }).some((p) => p.level === "error")).toBe(false);
        expect(placementProblems(r, olib, { object: "rock", x: 2, y: 1, rot: 0, solid: false } as Room["placements"][number], -1).some((p) => p.level === "error")).toBe(false);
    });

    it("water blocks the walk, the spawn and exits", async () => {
        const { blockedTiles } = await import("./rules.ts");
        const r = field();
        r.floor = { default: "meadow", tiles: { "0,2": "water", "1,2": "water", "2,2": "water", "3,2": "water", "4,2": "water", "5,2": "water" } };
        r.spawn = { x: 2, y: 0, facing: "north" };
        expect(blockedTiles(r, olib).get("2,2")).toBe("water");
        expect(unreachable(r, olib).length).toBe(6 * 2);
        expect(roomProblems({ ...r, spawn: { x: 1, y: 2, facing: "north" } }, olib, []).map((p) => p.message)).toContain("spawn 1,2 is on water");
        r.exits = [{ name: "the ford", x: 0, y: 2, facing: "west", to: "x", back: "b" }];
        expect(roomProblems(r, olib, ["x"]).map((p) => p.message)).toContain('exit "the ford" at 0,2 is on water');
    });

    it("counts tall objects against the room's cap (64, or one per 12 tiles)", () => {
        const r = field();
        r.size = { w: 16, h: 16 };
        r.placements = Array.from({ length: 40 }, (_, i) => ({ object: "oakTree", x: i % 16, y: 2 + Math.floor(i / 16) * 2, rot: 0 as const }));
        expect(roomProblems(r, olib, []).some((p) => p.level === "warning" && /40 tall objects/.test(p.message))).toBe(true);
        r.size = { w: 48, h: 48 };
        expect(roomProblems(r, olib, []).some((p) => /tall objects/.test(p.message))).toBe(false);
    });
});
