import { describe, expect, it } from "vitest";

import { OpLog, type Op } from "../model/ops.ts";
import { newRoom, type Room } from "../model/room.ts";
import { ageText, colourFor, LiveSession, nextBackoff, peerAlpha, pruneUndo, sameOp, trailIntensity, trailMerge, trailPrune, withTargets, wsUrl, type Hello, type ServerOp, type Who } from "./live.ts";

const base = (): Room => newRoom("t", "T", 8, 6, "carpet", "drywall");
const me: Who = { address: "0xaaaa", label: "ann" };
const bob: Who = { address: "0xbbbb", label: "bob" };
const place = (object: string, x: number, y: number): Op => ({ type: "place", placement: { object, x, y, rot: 0 } });
const hello = (room: Room, version = 10, extra: Partial<Hello> = {}): Hello => ({ type: "hello", you: me, room, version, seq: version, peers: [], trail: [], ...extra });
const remote = (seq: number, op: Op, by: Who = bob, touched: string[] = [], at = 1000): ServerOp => ({ type: "op", seq, version: seq, op, by, at, touched });

function session(room = base()): LiveSession {
    const s = new LiveSession(new OpLog(room));
    s.hello(hello(room));
    return s;
}

describe("withTargets", () => {
    it("adds the object the index points at, for every index-based op, against the intermediate state in a batch", () => {
        let r = base();
        r = { ...r, placements: [{ object: "desk", x: 1, y: 1, rot: 0 }, { object: "plant", x: 3, y: 3, rot: 1 }], exits: [{ name: "e", x: 0, y: 1, facing: "west", to: "office" }] };
        expect(withTargets(r, { type: "rotate", index: 1, rot: 2 })).toEqual({ type: "rotate", index: 1, rot: 2, target: { object: "plant", x: 3, y: 3, rot: 1 } });
        expect(withTargets(r, { type: "removeExit", index: 0 })).toEqual({ type: "removeExit", index: 0, target: r.exits[0] });
        expect(withTargets(r, place("chair", 5, 5))).toEqual(place("chair", 5, 5));
        const batch = withTargets(r, { type: "batch", ops: [{ type: "remove", index: 0 }, { type: "remove", index: 0 }] });
        expect(batch).toEqual({ type: "batch", ops: [{ type: "remove", index: 0, target: { object: "desk", x: 1, y: 1, rot: 0 } }, { type: "remove", index: 0, target: { object: "plant", x: 3, y: 3, rot: 1 } }] });
    });
    it("sameOp ignores targets and key order", () => {
        expect(sameOp({ type: "remove", index: 0, target: { object: "x", x: 0, y: 0, rot: 0 } }, { type: "remove", index: 0 })).toBe(true);
        expect(sameOp({ type: "move", x: 1, y: 2, index: 0 } as Op, { type: "move", index: 0, y: 2, x: 1 })).toBe(true);
        expect(sameOp(place("a", 1, 1), place("a", 1, 2))).toBe(false);
    });
});

describe("LiveSession: own ops and acks", () => {
    it("applies optimistically, sends base = server version, and tracks syncing → synced → saved", () => {
        const s = session();
        expect(s.syncState).toBe("saved");
        const m = s.dispatch(place("desk", 2, 2), "place");
        expect(m).toMatchObject({ type: "op", op: place("desk", 2, 2), base: 10 });
        expect(s.log.room.placements).toHaveLength(1);
        expect(s.syncState).toBe("syncing");
        s.ack(m.id, 11);
        expect(s.version).toBe(11);
        expect(s.syncState).toBe("syncing"); // the echo is still due
        expect(s.remoteOp(remote(11, place("desk", 2, 2), me))).toEqual({ kind: "own", resync: false });
        expect(s.log.room.placements).toHaveLength(1); // not applied twice
        expect(s.syncState).toBe("synced");
        s.saved(11);
        expect(s.syncState).toBe("saved");
    });

    it("undo and redo travel as ops (the inverse, then the original) and keep the stacks right", () => {
        const s = session();
        const a = s.dispatch(place("desk", 2, 2), "place desk");
        s.ack(a.id, 11);
        s.remoteOp(remote(11, place("desk", 2, 2), me));
        const u = s.undo();
        expect(u).toMatchObject({ type: "op", op: { type: "remove", index: 0, target: { object: "desk", x: 2, y: 2, rot: 0 } }, base: 11 });
        expect(s.log.room.placements).toEqual([]);
        expect(s.log.canUndo).toBe(false);
        expect(s.log.canRedo).toBe(true);
        expect(s.syncState).toBe("syncing");
        const r = s.redo();
        expect(r).toMatchObject({ op: place("desk", 2, 2) });
        expect(s.log.room.placements).toHaveLength(1);
        expect(s.log.canUndo).toBe(true);
        expect(s.log.canRedo).toBe(false);
        expect(s.undo()).not.toBeNull();
        expect(s.undo()).toBeNull();
        expect(s.redo()).not.toBeNull();
        expect(s.redo()).toBeNull();
        expect(s.pending.size).toBe(4);
    });

    it("an unknown ack is ignored", () => {
        const s = session();
        s.ack("nope", 99);
        expect(s.version).toBe(10);
        expect(s.syncState).toBe("saved");
    });

    it("an LWW batch echo applies only the removals the server added", () => {
        const s = session({ ...base(), placements: [{ object: "desk", x: 2, y: 2, rot: 0 }] });
        const m = s.dispatch(place("plant", 2, 2));
        s.ack(m.id, 11);
        const r = s.remoteOp(remote(11, { type: "batch", ops: [{ type: "remove", index: 0 }, place("plant", 2, 2)] }, me));
        expect(r).toEqual({ kind: "lww", resync: false });
        expect(s.log.room.placements).toEqual([{ object: "plant", x: 2, y: 2, rot: 0 }]);
    });

    it("an echo that is neither ours nor an LWW wrapper asks for a resync", () => {
        const s = session();
        const m = s.dispatch(place("plant", 2, 2));
        s.ack(m.id, 11);
        expect(s.remoteOp(remote(11, place("desk", 1, 1), me))).toEqual({ kind: "own", resync: true });
    });
});

describe("LiveSession: remote ops", () => {
    it("applies someone else's op, bumps the version, clears redo and records the trail", () => {
        const s = session();
        s.dispatch({ type: "setNotes", notes: "a" });
        s.log.undo();
        expect(s.log.canRedo).toBe(true);
        const at = 1_760_000_005_000;
        const r = s.remoteOp(remote(11, place("desk", 2, 2), bob, ["2,2"], at), at);
        expect(r).toEqual({ kind: "remote", resync: false });
        expect(s.version).toBe(11);
        expect(s.log.room.placements).toEqual([{ object: "desk", x: 2, y: 2, rot: 0 }]);
        expect(s.log.canRedo).toBe(false);
        expect(s.trail).toEqual([{ key: "2,2", by: bob, at }]);
    });

    it("a remote op that does not apply asks for a resync and leaves the room alone", () => {
        const s = session();
        const before = JSON.stringify(s.log.room);
        expect(s.remoteOp(remote(11, { type: "remove", index: 4 }))).toEqual({ kind: "remote", resync: true });
        expect(JSON.stringify(s.log.room)).toBe(before);
    });

    it("drops undo entries whose inverse no longer applies, keeps the rest", () => {
        const s = session();
        s.dispatch({ type: "setNotes", notes: "n" }); // inverse: setNotes "" (always applies)
        s.dispatch(place("desk", 1, 1)); // inverse: remove index 0
        s.dispatch({ type: "setName", name: "N" }); // inverse: setName "T"
        expect(s.log.past).toHaveLength(3);
        // bob removes our desk: "remove 0" no longer applies, so that entry and the older one go
        s.remoteOp(remote(11, { type: "remove", index: 0 }));
        expect(s.log.past.map((e) => e.op.type)).toEqual(["setName"]);
        expect(s.log.canUndo).toBe(true);
        s.log.undo();
        expect(s.log.room.name).toBe("T");
    });

    it("pruneUndo keeps a fully applicable history untouched", () => {
        const log = new OpLog(base());
        log.do(place("a", 1, 1));
        log.do({ type: "rotate", index: 0, rot: 1 });
        expect(pruneUndo(log)).toBe(0);
        expect(log.past).toHaveLength(2);
    });

    it("a batch of remote ops (LWW by the server) applies in order", () => {
        const s = session({ ...base(), placements: [{ object: "desk", x: 2, y: 2, rot: 0 }, { object: "chair", x: 4, y: 4, rot: 0 }] });
        s.remoteOp(remote(11, { type: "batch", ops: [{ type: "remove", index: 0 }, place("sofa", 2, 2)] }));
        expect(s.log.room.placements.map((p) => p.object)).toEqual(["chair", "sofa"]);
        expect(s.version).toBe(11);
    });

    it("the trail ignores our own touched tiles", () => {
        const s = session();
        const m = s.dispatch(place("desk", 2, 2));
        s.ack(m.id, 11);
        s.remoteOp(remote(11, place("desk", 2, 2), me, ["2,2"]));
        expect(s.trail).toEqual([]);
    });
});

describe("LiveSession: reject, room, reconnect", () => {
    it("reject / room reset the log and forget in-flight ops", () => {
        const s = session();
        s.dispatch(place("desk", 2, 2));
        const server = { ...base(), notes: "server" };
        s.reset(server, 20);
        expect(s.log.room).toEqual(server);
        expect(s.version).toBe(20);
        expect(s.pending.size).toBe(0);
        expect(s.log.canUndo).toBe(false);
        expect(s.syncState).toBe("synced"); // 20 > committed 10 until a saved arrives
    });

    it("hello after a drop resyncs to the server room and re-sends what was never acked", () => {
        const s = session();
        const a = s.dispatch(place("desk", 2, 2));
        const b = s.dispatch({ type: "rotate", index: 0, rot: 1 });
        s.ack(a.id, 11); // acked, so not re-sent
        const server = { ...base(), placements: [{ object: "desk", x: 2, y: 2, rot: 0 as const }], notes: "from server" };
        const resend = s.hello(hello(server, 11));
        expect(resend.map((m) => m.id)).toEqual([b.id]);
        expect(resend[0]).toMatchObject({ op: { type: "rotate", index: 0, rot: 1, target: { object: "desk", x: 2, y: 2, rot: 0 } }, base: 11 });
        expect(s.log.room.notes).toBe("from server");
        expect(s.log.room.placements[0].rot).toBe(1); // replayed locally
        expect(s.version).toBe(11);
        expect(s.acked.size).toBe(0);
        expect(s.syncState).toBe("syncing");
    });

    it("hello drops pending ops that no longer apply to the server room", () => {
        const s = session({ ...base(), placements: [{ object: "desk", x: 2, y: 2, rot: 0 }] });
        s.dispatch({ type: "remove", index: 0 });
        const resend = s.hello(hello(base(), 12));
        expect(resend).toEqual([]);
        expect(s.pending.size).toBe(0);
        expect(s.syncState).toBe("saved");
    });

    it("hello filters me out of the peers and prunes the trail", () => {
        const s = new LiveSession(new OpLog(base()));
        const now = Date.now();
        s.hello(hello(base(), 1, { peers: [{ ...me, x: 1, y: 1, lastSeen: now }, { ...bob, x: 2, y: 2, lastSeen: now }], trail: [{ key: "1,1", by: bob, at: now - 1000 }, { key: "2,2", by: bob, at: now - 120_000 }] }));
        expect(s.peers.map((p) => p.address)).toEqual([bob.address]);
        expect(s.trail.map((t) => t.key)).toEqual(["1,1"]);
    });

    it("backoff doubles from 1 s and caps at 10 s", () => {
        const seq: number[] = [];
        let b: number | null = null;
        for (let i = 0; i < 6; i++) seq.push((b = nextBackoff(b)));
        expect(seq).toEqual([1000, 2000, 4000, 8000, 10000, 10000]);
    });
});

describe("trail and presence", () => {
    it("trailMerge replaces older entries for the same tile", () => {
        const t = trailMerge([{ key: "1,1", by: bob, at: 1 }, { key: "2,2", by: bob, at: 1 }], ["1,1", "3,3"], me, 9);
        expect(t).toEqual([{ key: "2,2", by: bob, at: 1 }, { key: "1,1", by: me, at: 9 }, { key: "3,3", by: me, at: 9 }]);
    });
    it("trail ages out at 60 s and its intensity decays linearly", () => {
        const now = 100_000;
        expect(trailPrune([{ key: "a", by: bob, at: now - 59_000 }, { key: "b", by: bob, at: now - 61_000 }], now).map((t) => t.key)).toEqual(["a"]);
        expect(trailIntensity(now, now)).toBe(1);
        expect(trailIntensity(now - 30_000, now)).toBeCloseTo(0.5);
        expect(trailIntensity(now - 60_000, now)).toBe(0);
        expect(trailIntensity(now - 90_000, now)).toBe(0);
    });
    it("the session scales seconds timestamps to ms where messages come in", () => {
        const s = session();
        s.remoteOp(remote(11, place("desk", 2, 2), bob, ["2,2"], 1_760_000_000));
        expect(s.trail[0].at).toBe(1_760_000_000_000);
        s.presence([{ ...bob, x: 1, y: 1, lastSeen: 1_760_000_000 }]);
        expect(s.peers[0].lastSeen).toBe(1_760_000_000_000);
    });
    it("peers fade after 5 s and are gone after 30 s", () => {
        const now = 1_000_000;
        expect(peerAlpha(now - 1000, now)).toBe(1);
        expect(peerAlpha(now - 5000, now)).toBe(1);
        expect(peerAlpha(now - 17_500, now)).toBeCloseTo(0.625);
        expect(peerAlpha(now - 30_000, now)).toBeNull();
    });
    it("colours are stable per address and case-insensitive", () => {
        expect(colourFor("0xAbCd")).toBe(colourFor("0xabcd"));
        expect(colourFor("0xaaaa")).toBe(colourFor("0xaaaa"));
        expect(colourFor("0xaaaa")).not.toBe(colourFor("0xbbbb"));
        expect(colourFor("0xaaaa")).toMatch(/^hsl\(\d+ 70% 60%\)$/);
    });
    it("ageText", () => {
        expect(ageText(10_000, 13_400)).toBe("3 s ago");
        expect(ageText(0, 125_000)).toBe("2 min ago");
        expect(ageText(0, 7_200_000)).toBe("2 h ago");
    });
});

describe("eta", () => {
    it("wsUrl follows the page's scheme", () => {
        expect(wsUrl("lobby", { protocol: "http:", host: "127.0.0.1:3180" })).toBe("ws://127.0.0.1:3180/ws?room=lobby");
        expect(wsUrl("lobby", { protocol: "https:", host: "b.example" })).toBe("wss://b.example/ws?room=lobby");
    });
});
