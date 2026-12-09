import { describe, expect, it } from "vitest";

import { Shape, type Library } from "./library.ts";
import { apply, invert, OpLog } from "./ops.ts";
import { newRoom, NEW_ROOM_SIZE, type Room } from "./room.ts";
import { contentBounds, estimateCost, fitToContent, growFor, newVista } from "./size.ts";
import { originFits } from "../../../../packages/world-authoring/src/room-model.ts";
import { serializeRoom } from "./serialize.ts";

const lib: Library = {
    source: "test",
    floors: [{ key: "meadow", name: "m", rgb: 0, kind: "underlay" }, { key: "path", name: "p", rgb: 0, kind: "overlay" }],
    objects: [
        { key: "fence", name: "Fence", category: "wall", footprint: { w: 1, h: 1 }, shapes: [Shape.WALL], rotations: [0, 1, 2, 3], solid: true, budget: 40 },
        { key: "oak", name: "Oak", category: "nature", footprint: { w: 2, h: 2 }, shapes: [Shape.NORMAL], rotations: [0, 1, 2, 3], solid: true, budget: 40 },
    ],
};

/** An 8 x 8 draft with a region, an exit on the south edge, a fence piece on the west edge and an oak. */
function room(over: Partial<Room> = {}): Room {
    return {
        ...newRoom("glade", "Glade", NEW_ROOM_SIZE, NEW_ROOM_SIZE, "meadow", "none"),
        boundary: "none",
        region: { mapX: 5, mapY: 13, originX: 28, originY: 28, level: 0 },
        placements: [
            { object: "oak", x: 3, y: 3, rot: 0 },
            { object: "fence", x: 0, y: 4, rot: 0 },
        ],
        exits: [{ name: "south", x: 4, y: 0, facing: "south", to: "office" }],
        spawn: { x: 4, y: 1, facing: "north" },
        ...over,
    };
}

describe("rooms grow as you build (ADR 0016)", () => {
    it("starts 8 x 8", () => {
        expect(NEW_ROOM_SIZE).toBe(8);
    });

    it("a tile past the east edge grows the east side by one 8-tile step; nothing moves", () => {
        const r = room();
        const op = growFor(r, lib, [{ x: 9, y: 2 }])!;
        const next = apply(r, op);
        expect(next.size).toEqual({ w: 16, h: 8 });
        expect(next.placements).toEqual(r.placements);
        expect(next.region).toEqual(r.region);
    });

    it("growing west shifts content and the origin so every world tile stays put; exits and edge walls ride the edge", () => {
        const r = room();
        const op = growFor(r, lib, [{ x: -1, y: 5 }, { x: 2, y: -3 }])!;
        const next = apply(r, op);
        expect(next.size).toEqual({ w: 16, h: 16 });
        expect(next.placements[0]).toMatchObject({ x: 11, y: 11 });
        expect(next.region).toMatchObject({ originX: 20, originY: 20 });
        // world tile of the oak unchanged
        expect(next.region!.originX + next.placements[0].x).toBe(r.region!.originX + r.placements[0].x);
        // the south exit stays on the (new) south edge; the west fence on the (new) west edge
        expect(next.exits[0]).toMatchObject({ x: 12, y: 0 });
        expect(next.placements[1]).toMatchObject({ x: 0, y: 12 });
        // one undo step restores the room exactly
        const log = new OpLog(r);
        log.do(op);
        expect(log.undo()).toEqual(r);
    });

    it("never grows past the ceiling: 48 without a vista, 64 with one", () => {
        const r = room({ size: { w: 44, h: 8 }, region: { mapX: 5, mapY: 13, originX: 10, originY: 28, level: 0 } });
        const op = growFor(r, lib, [{ x: 60, y: 2 }])!;
        expect(apply(r, op).size.w).toBe(48);
        expect(growFor({ ...r, size: { w: 48, h: 8 } }, lib, [{ x: 50, y: 2 }])).toBeUndefined();
        const ext = room({ size: { w: 56, h: 8 }, vista: newVista("forest", 1), outdoor: {}, region: { mapX: 1, mapY: 66, originX: 4, originY: 28, level: 0 } });
        expect(apply(ext, growFor(ext, lib, [{ x: 60, y: 2 }])!).size.w).toBe(64);
    });

    it("re-centres a draft's origin when growth would leave its square", () => {
        const r = room({ region: { mapX: 5, mapY: 13, originX: 9, originY: 28, level: 0 } });
        const next = apply(r, growFor(r, lib, [{ x: -2, y: 1 }])!);
        expect(originFits(next, next.region!)).toBe(true);
        expect(next.region!.originX).toBe(Math.floor((64 - 16) / 2));
    });

    it("fit to content trims empty margins to the content plus a border, keeps exits on their edge, and undoes", () => {
        const r = apply(room(), growFor(room(), lib, [{ x: -9, y: -9 }, { x: 20, y: 20 }])!);
        expect(r.size).toEqual({ w: 40, h: 40 });
        const op = fitToContent(r, lib)!;
        const t = apply(r, op);
        const b = contentBounds(r, lib)!;
        expect(t.size).toEqual({ w: b.x1 - b.x0 + 3, h: b.y1 - b.y0 + 3 });
        expect(t.exits[0].y).toBe(0);
        expect(t.placements[1].x).toBe(0);
        expect(apply(t, invert(r, op))).toEqual(r);
        expect(fitToContent(t, lib)).toBeUndefined();
    });

    it("a resize that would cut content off is refused", () => {
        expect(() => apply(room(), { type: "resize", w: 4, h: 4, dx: 0, dy: 0 })).toThrow(/outside the room/);
    });

    it("estimates bytes and gas; warns near the ceiling; an exterior room serialises its vista", () => {
        const r = room();
        const c = estimateCost(r, lib, serializeRoom(r).length);
        expect(c.files["terrain.bin"]).toBe(58_000);
        expect(c.bytes).toBeGreaterThan(60_000);
        expect(c.gas).toBeGreaterThan(c.bytes * 200);
        expect(c.warn).toBeNull();
        expect(estimateCost(room({ size: { w: 44, h: 8 } }), lib, 2000).warn).toMatch(/large/);
        const ext = room({ vista: { seed: 9, sides: { north: "hills", east: "river", south: "forest", west: "meadow" } }, outdoor: {} });
        expect(serializeRoom(ext)).toContain('"vista": {\n    "seed": 9,\n    "sides": {\n      "north": "hills"');
        expect(apply(ext, invert(ext, { type: "setVista", vista: null }))).toEqual(ext);
    });
});
