import { describe, expect, it } from "vitest";

import { OpLog, type Op } from "./ops.ts";
import { ghostAt, ghostsOf, ghostsOfRoom, libraryRowOf, meshEntryOf, withObjects } from "./ghosts.ts";
import type { Library } from "./library.ts";
import { newRoom, type Room } from "./room.ts";
import { LiveSession, type Hello, type ServerOp, type Who } from "../state/live.ts";
import { foldStep } from "../state/useDescribe.ts";

const lib: Library = {
    source: "test",
    floors: [{ key: "carpet", name: "Carpet", rgb: 0x666666, kind: "overlay" }],
    objects: [
        { key: "drywall", name: "Wall", category: "wall", footprint: { w: 1, h: 1 }, shapes: [0, 2], rotations: [0, 1, 2, 3], solid: true, budget: 40 },
        { key: "desk", name: "Desk", category: "furniture", footprint: { w: 2, h: 1 }, shapes: [10], rotations: [0, 1, 2, 3], solid: true, budget: 160 },
        { key: "plant", name: "Plant", category: "plant", footprint: { w: 1, h: 1 }, shapes: [10], rotations: [0, 1, 2, 3], solid: true, budget: 80 },
    ],
};
const room = (): Room => ({
    ...newRoom("t", "T", 10, 8, "carpet", "drywall"),
    placements: [
        { object: "desk", x: 2, y: 2, rot: 0 },
        { object: "plant", x: 6, y: 5, rot: 0 },
    ],
});

describe("ghostsOf", () => {
    it("walks the ops in order, so indices shift as Accept will shift them", () => {
        const ops: Op[] = [
            { type: "place", placement: { object: "plant", x: 4, y: 4, rot: 0 } },
            { type: "remove", index: 0 },
            { type: "move", index: 0, x: 7, y: 6 }, // the plant, now index 0
            { type: "setFloor", tiles: [{ key: "1,1", floor: "carpet" }] },
            { type: "setSpawn", spawn: { x: 3, y: 3, facing: "north" } },
        ];
        const g = ghostsOf(room(), lib, ops);
        expect(g.map((x) => x.kind)).toEqual(["add", "remove", "move", "floor", "spawn"]);
        expect(g[1].placement?.object).toBe("desk");
        expect(g[1].tiles).toEqual([
            { x: 2, y: 2 },
            { x: 3, y: 2 },
        ]);
        expect(g[2].from).toMatchObject({ object: "plant", x: 6, y: 5 });
        expect(g[2].placement).toMatchObject({ object: "plant", x: 7, y: 6 });
        expect(ghostAt(g[2], { x: 7, y: 6 })).toBe(true);
        expect(ghostAt(g[0], { x: 7, y: 6 })).toBe(false);
    });
    it("flattens batches and skips an op that no longer applies (a stale proposal)", () => {
        const g = ghostsOf(room(), lib, [
            {
                type: "batch",
                ops: [
                    { type: "remove", index: 9 },
                    { type: "rotate", index: 0, rot: 1 },
                ],
            },
        ]);
        expect(g.map((x) => x.kind)).toEqual(["turn"]);
        expect(g[0].tiles).toEqual([
            { x: 2, y: 2 },
            { x: 2, y: 3 },
        ]);
    });
    it("a whole proposed room is all adds", () => {
        expect(ghostsOfRoom(room(), lib).map((g) => g.kind)).toEqual(["add", "add"]);
    });
});

describe("generated objects in the library", () => {
    const row = {
        variant: "A",
        key: "mossyStone",
        name: "Mossy stone",
        category: "furniture",
        footprint: { w: 1, h: 1 },
        placement: "normal" as const,
        solid: true,
        triangles: 20,
        budget: 160,
        ambient: 30,
        contrast: 500,
        mesh: { vertices: [], faces: [] },
        spec: { style: "adventure" },
        renders: [],
    };
    it("rows carry the shape for their placement, the style as the set, and the generated flag", () => {
        const r = libraryRowOf(row);
        expect(r).toMatchObject({ key: "mossyStone", shapes: [10], set: "adventure", generated: true });
        expect(libraryRowOf({ ...row, placement: "wallDecoration" }).shapes).toEqual([4]);
        expect(meshEntryOf(row, "mossyStone@p:A").key).toBe("mossyStone@p:A");
    });
    it("withObjects appends new keys only", () => {
        const l = withObjects(lib, [libraryRowOf(row), { ...lib.objects[1] }]);
        expect(l.objects.map((o) => o.key)).toEqual(["drywall", "desk", "plant", "mossyStone"]);
        expect(withObjects(lib, [])).toBe(lib);
    });
});

describe("foldStep", () => {
    it("a done closes the newest open row of its step; repeated rounds get rows of their own", () => {
        let rows = foldStep([], { step: "read", state: "run", label: "Reading" });
        rows = foldStep(rows, { step: "read", state: "done", label: "Reading", ms: 300 });
        rows = foldStep(rows, { step: "plan", state: "run", label: "Laying it out" });
        rows = foldStep(rows, { step: "plan", state: "done", label: "Laying it out", ms: 9000 });
        rows = foldStep(rows, { step: "repair", state: "run", label: "Fixing an overlap" });
        rows = foldStep(rows, { step: "repair", state: "done", label: "Fixing an overlap", ms: 10 });
        rows = foldStep(rows, { step: "plan", state: "run", label: "Laying it out again" });
        expect(rows.map((r) => `${r.step}:${r.state}`)).toEqual(["read:done", "plan:done", "repair:done", "plan:run"]);
        expect(rows[1].ms).toBe(9000);
    });
});

describe("LiveSession.claim: an accepted proposal is one undo step", () => {
    const me: Who = { address: "0xaaaa", label: "ann" };
    const hello = (r: Room): Hello => ({ type: "hello", you: me, room: r, version: 10, seq: 10, peers: [], trail: [] });
    const batch: Op = {
        type: "batch",
        ops: [
            { type: "place", placement: { object: "plant", x: 4, y: 4, rot: 0 } },
            { type: "place", placement: { object: "plant", x: 5, y: 4, rot: 0 } },
        ],
    };
    const op = (seq: number): ServerOp => ({ type: "op", seq, version: seq, op: batch, by: me, at: 1, touched: ["4,4", "5,4"] });
    for (const order of ["broadcast first", "answer first"]) {
        it(`${order}: the batch becomes the newest undo step and undo removes both`, () => {
            const s = new LiveSession(new OpLog(room()));
            s.hello(hello(room()));
            if (order === "broadcast first") {
                s.remoteOp(op(11));
                expect(s.claim(11, "Describe it")).toBe(true);
            } else {
                expect(s.claim(11, "Describe it")).toBe(false);
                s.remoteOp(op(11));
            }
            expect(s.log.past.at(-1)?.label).toBe("Describe it");
            expect(s.log.room.placements).toHaveLength(4);
            const msg = s.undo();
            expect(msg?.op.type).toBe("batch");
            expect(s.log.room.placements).toHaveLength(2);
        });
    }
});
