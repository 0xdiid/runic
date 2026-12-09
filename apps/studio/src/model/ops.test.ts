import { describe, expect, it } from "vitest";

import { apply, invert, OpLog, type Op } from "./ops.ts";
import { newRoom, type Room } from "./room.ts";

const base = (): Room => newRoom("t", "T", 8, 6, "carpet", "drywall");

describe("ops: apply/invert", () => {
    const cases: Array<[string, (r: Room) => Op]> = [
        ["place", () => ({ type: "place", placement: { object: "desk", x: 2, y: 2, rot: 0 } })],
        ["insert", () => ({ type: "insert", index: 0, placement: { object: "plant", x: 1, y: 1, rot: 0 } })],
        ["setFloor", () => ({ type: "setFloor", tiles: [{ key: "1,1", floor: "tile" }, { key: "2,2", floor: null }] })],
        ["setFloorDefault", () => ({ type: "setFloorDefault", floor: "tile" })],
        ["setShell", () => ({ type: "setShell", shell: "glassWall" })],
        ["setSpawn", () => ({ type: "setSpawn", spawn: { x: 1, y: 1, facing: "east" } })],
        ["setSpecial add", () => ({ type: "setSpecial", key: "door", special: { x: 0, y: 0, say: "hi" } })],
        ["setNarration", () => ({ type: "setNarration", narration: { enter: ["a"], look: [] } })],
        ["addExit", () => ({ type: "addExit", exit: { name: "n", x: 0, y: 1, facing: "west", to: "office", back: "b" } })],
        ["setNotes", () => ({ type: "setNotes", notes: "x" })],
        ["setName", () => ({ type: "setName", name: "Y" })],
        ["setStatus", () => ({ type: "setStatus", status: "review" })],
        ["setUnreachableOk", () => ({ type: "setUnreachableOk", tiles: ["1,1"] })],
        ["setBoundary partial", () => ({ type: "setBoundary", boundary: "partial", shellSides: ["north", "east"] })],
        ["setBoundary none", () => ({ type: "setBoundary", boundary: "none", shellSides: null })],
        ["setOutdoor", () => ({ type: "setOutdoor", outdoor: { sky: "#9db3c4", light: "dusk", ground: "meadow" } })],
        ["setHeights", () => ({ type: "setHeights", tiles: [{ key: "1,1", height: 4 }, { key: "2,1", height: 2 }] })],
    ];
    for (const [name, mk] of cases) {
        it(`${name} round-trips through its inverse`, () => {
            const r0 = base();
            const op = mk(r0);
            const inv = invert(r0, op);
            const r1 = apply(r0, op);
            expect(r1).not.toEqual(r0);
            expect(apply(r1, inv)).toEqual(r0);
        });
    }

    it("remove/rotate/move/setShape invert against a populated room", () => {
        let r = base();
        r = apply(r, { type: "place", placement: { object: "desk", x: 2, y: 2, rot: 0 } });
        r = apply(r, { type: "place", placement: { object: "plant", x: 4, y: 2, rot: 1, shape: 10 } });
        for (const op of [
            { type: "remove", index: 0 },
            { type: "rotate", index: 1, rot: 3 },
            { type: "move", index: 0, x: 5, y: 5 },
            { type: "setShape", index: 0, shape: 22 },
            { type: "setShape", index: 1, shape: undefined },
            { type: "setFlags", index: 0, solid: null, walkable: true },
            { type: "setFlags", index: 1, solid: false, walkable: null },
        ] as Op[]) {
            const inv = invert(r, op);
            expect(apply(apply(r, op), inv)).toEqual(r);
        }
    });

    it("moving, turning or reshaping a placement keeps its id (world format 2)", () => {
        let r = base();
        r = apply(r, { type: "place", placement: { object: "desk", x: 2, y: 2, rot: 0, id: "front-desk" } });
        for (const op of [{ type: "move", index: 0, x: 3, y: 3 }, { type: "rotate", index: 0, rot: 2 }, { type: "setShape", index: 0, shape: 10 }, { type: "setFlags", index: 0, solid: false, walkable: null }] as Op[]) {
            r = apply(r, op);
            expect(r.placements[0].id).toBe("front-desk");
        }
    });

    it("insertExit restores the removed exit at its index", () => {
        let r = base();
        for (let i = 0; i < 3; i++) r = apply(r, { type: "addExit", exit: { name: `e${i}`, x: 0, y: i + 1, facing: "west", to: "office" } });
        const op: Op = { type: "removeExit", index: 1 };
        const inv = invert(r, op);
        const r1 = apply(r, op);
        expect(r1.exits.map((e) => e.name)).toEqual(["e0", "e2"]);
        expect(apply(r1, inv)).toEqual(r);
    });

    it("batch inverts in reverse order", () => {
        const r = base();
        const op: Op = {
            type: "batch",
            ops: [
                { type: "place", placement: { object: "desk", x: 2, y: 2, rot: 0 } },
                { type: "remove", index: 0 },
                { type: "place", placement: { object: "plant", x: 3, y: 3, rot: 0 } },
                { type: "setSpawn", spawn: { x: 3, y: 4, facing: "south" } },
            ],
        };
        const inv = invert(r, op);
        const r1 = apply(r, op);
        expect(r1.placements).toEqual([{ object: "plant", x: 3, y: 3, rot: 0 }]);
        expect(apply(r1, inv)).toEqual(r);
    });

    it("apply never mutates its input", () => {
        const r = base();
        const frozen = JSON.stringify(r);
        apply(r, { type: "place", placement: { object: "desk", x: 2, y: 2, rot: 0 } });
        apply(r, { type: "setFloor", tiles: [{ key: "1,1", floor: "x" }] });
        apply(r, { type: "setSpecial", key: "a", special: { x: 1, y: 1, say: "s" } });
        expect(JSON.stringify(r)).toBe(frozen);
    });

    it("rejects out-of-range indices", () => {
        expect(() => apply(base(), { type: "remove", index: 0 })).toThrow(RangeError);
        expect(() => invert(base(), { type: "rotate", index: 3, rot: 1 })).toThrow(RangeError);
    });
});

describe("OpLog undo/redo", () => {
    it("undoes and redoes in order, clearing redo on a new op", () => {
        const log = new OpLog(base());
        log.do({ type: "place", placement: { object: "desk", x: 2, y: 2, rot: 0 } }, "place desk");
        log.do({ type: "rotate", index: 0, rot: 2 });
        log.do({ type: "setNotes", notes: "n" });
        expect(log.room.placements[0].rot).toBe(2);
        expect(log.canUndo).toBe(true);
        expect(log.canRedo).toBe(false);
        log.undo();
        expect(log.room.notes).toBe("");
        log.undo();
        expect(log.room.placements[0].rot).toBe(0);
        expect(log.canRedo).toBe(true);
        log.redo();
        expect(log.room.placements[0].rot).toBe(2);
        log.undo();
        log.do({ type: "setName", name: "Z" });
        expect(log.canRedo).toBe(false);
        expect(log.room.placements[0].rot).toBe(0);
        expect(log.room.name).toBe("Z");
        log.undo();
        log.undo();
        expect(log.room).toEqual(base());
        expect(log.canUndo).toBe(false);
        expect(log.undo()).toEqual(base()); // no-op at the start
    });

    it("version bumps on every change and reset clears history", () => {
        const log = new OpLog(base());
        const v0 = log.version;
        log.do({ type: "setNotes", notes: "a" });
        log.undo();
        log.redo();
        expect(log.version).toBe(v0 + 3);
        log.reset(base());
        expect(log.canUndo).toBe(false);
        expect(log.canRedo).toBe(false);
    });

    it("a hundred random ops undo back to the start", () => {
        const log = new OpLog(base());
        let seed = 7;
        const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
        const start = JSON.stringify(log.room);
        for (let i = 0; i < 100; i++) {
            const n = log.room.placements.length;
            const pick = rnd(n ? 5 : 1);
            if (pick === 0) log.do({ type: "place", placement: { object: ["desk", "plant", "chair"][rnd(3)], x: rnd(8), y: rnd(6), rot: rnd(4) as 0 } });
            else if (pick === 1) log.do({ type: "remove", index: rnd(n) });
            else if (pick === 2) log.do({ type: "rotate", index: rnd(n), rot: rnd(4) as 0 });
            else if (pick === 3) log.do({ type: "setFloor", tiles: [{ key: `${rnd(8)},${rnd(6)}`, floor: rnd(2) ? "x" : null }] });
            else log.do({ type: "setSpecial", key: `s${rnd(3)}`, special: rnd(2) ? { x: rnd(8), y: rnd(6), say: "s" } : null });
        }
        const end = JSON.stringify(log.room);
        while (log.canUndo) log.undo();
        expect(JSON.stringify(log.room)).toBe(start);
        while (log.canRedo) log.redo();
        expect(JSON.stringify(log.room)).toBe(end);
    });
});
