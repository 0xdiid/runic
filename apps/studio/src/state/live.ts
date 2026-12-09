// Live editing over the service's WebSocket, as pure logic
// over an OpLog so it can be unit-tested without a socket: the client's view of the server version,
// optimistic local ops and their acks, remote ops applied on top (undo entries whose inverse no longer
// applies are dropped), the "edited by" trail, presence colours and fades, and reconnect backoff. useEditor.ts
// owns the socket and feeds messages in.

import { apply, invert, type Op, type OpLog } from "../model/ops.ts";
import type { Exit, Placement, Room } from "../model/room.ts";
import type { RoomStatus } from "../api.ts";

export type Who = { address: string; label: string };
export type Peer = Who & { x: number | null; y: number | null; tool?: string | null; lastSeen: number };
export type TrailEntry = { key: string; by: Who; at: number };

export type Hello = { type: "hello"; you: Who; room: Room; version: number; seq: number; peers: Peer[]; trail: TrailEntry[] };
export type ServerOp = { type: "op"; seq: number; version: number; op: Op; by: Who; at: number; touched: string[] };
export type ServerMsg =
    | Hello
    | ServerOp
    | { type: "ack"; id: string; seq: number }
    | { type: "reject"; id: string; reason: string; room: Room; version: number }
    | { type: "presence"; peers: Peer[] }
    | { type: "saved"; version: number }
    | { type: "status"; status: RoomStatus }
    | { type: "room"; room: Room; version: number }
    | { type: "pong" };

export type ClientOp = { type: "op"; id: string; op: Op; base: number };
export type ClientMsg = ClientOp | { type: "cursor"; x: number | null; y: number | null; tool: string | null } | { type: "ping" };

export type SyncState = "syncing" | "synced" | "saved";

/* ----------------------------------------------------------------------------------------------- ops */

let seq = 0;
const prefix = Math.random().toString(36).slice(2, 8);
export const newOpId = (): string => `${prefix}-${++seq}`;

/** The op with `target` filled in for every index-based op, each against the state it applies to. */
export function withTargets(room: Room, op: Op): Op {
    switch (op.type) {
        case "remove":
        case "rotate":
        case "move":
        case "setShape":
        case "setFlags": {
            const target: Placement | undefined = room.placements[op.index];
            return target ? { ...op, target: { ...target } } : op;
        }
        case "setExit":
        case "removeExit": {
            const target: Exit | undefined = room.exits[op.index];
            return target ? { ...op, target: { ...target } } : op;
        }
        case "batch": {
            const ops: Op[] = [];
            let cur = room;
            for (const o of op.ops) {
                ops.push(withTargets(cur, o));
                cur = apply(cur, o);
            }
            return { type: "batch", ops };
        }
        default:
            return op;
    }
}

function stripTargets(op: Op): Op {
    if (op.type === "batch") return { type: "batch", ops: op.ops.map(stripTargets) };
    if ("target" in op) {
        const { target: _t, ...rest } = op;
        return rest as Op;
    }
    return op;
}

function stable(v: unknown): string {
    if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
    if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        return `{${Object.keys(o)
            .filter((k) => o[k] !== undefined)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
            .join(",")}}`;
    }
    return JSON.stringify(v);
}

export const sameOp = (a: Op, b: Op): boolean => stable(stripTargets(a)) === stable(stripTargets(b));

/**
 * Drop undo entries whose inverse no longer applies after a remote change: walking back from the newest,
 * each inverse is tried against the state the previous ones produce; the first that throws ends the
 * usable history (it and everything older go).
 */
export function pruneUndo(log: OpLog): number {
    let cur = log.room;
    for (let i = log.past.length - 1; i >= 0; i--) {
        try {
            cur = apply(cur, log.past[i].inverse);
        } catch {
            const dropped = i + 1;
            log.past.splice(0, dropped);
            return dropped;
        }
    }
    return 0;
}

export type RemoteResult = { kind: "own" | "remote" | "lww"; resync: boolean };

/** One room's live session: the op log plus everything the protocol needs the client to remember. */
export class LiveSession {
    /** the server version this client has caught up to */
    version = 0;
    /** version of the last commit the server reported (hello counts as committed) */
    committedVersion = 0;
    me: Who | null = null;
    /** sent (or queued) and not acked yet, in send order */
    readonly pending = new Map<string, ClientOp>();
    /** acked and awaiting the broadcast echo: seq → the op as sent */
    readonly acked = new Map<number, Op>();
    trail: TrailEntry[] = [];
    peers: Peer[] = [];

    /** recent remote ops by seq with the inverse they had when they applied (an accepted proposal claims one) */
    private readonly recent = new Map<number, { op: Op; inverse: Op }>();
    /** seqs claimed before their broadcast arrived: seq → undo label */
    private readonly claims = new Map<number, string>();

    readonly log: OpLog;

    constructor(log: OpLog) {
        this.log = log;
    }

    get syncState(): SyncState {
        if (this.pending.size || this.acked.size) return "syncing";
        return this.version > this.committedVersion ? "synced" : "saved";
    }

    /** Apply locally (optimistic) and return the message to send. */
    dispatch(op: Op, label?: string, id: string = newOpId()): ClientOp {
        const wire = withTargets(this.log.room, op);
        this.log.do(op, label);
        const msg: ClientOp = { type: "op", id, op: wire, base: this.version };
        this.pending.set(id, msg);
        return msg;
    }

    /** Undo is an edit like any other: the inverse travels as an op; the entry moves to the redo stack. */
    undo(id: string = newOpId()): ClientOp | null {
        const e = this.log.past.pop();
        if (!e) return null;
        const wire = withTargets(this.log.room, e.inverse);
        this.log.room = apply(this.log.room, e.inverse);
        this.log.future.push(e);
        this.log.version++;
        const msg: ClientOp = { type: "op", id, op: wire, base: this.version };
        this.pending.set(id, msg);
        return msg;
    }

    redo(id: string = newOpId()): ClientOp | null {
        const e = this.log.future.pop();
        if (!e) return null;
        const wire = withTargets(this.log.room, e.op);
        this.log.room = apply(this.log.room, e.op);
        this.log.past.push(e);
        this.log.version++;
        const msg: ClientOp = { type: "op", id, op: wire, base: this.version };
        this.pending.set(id, msg);
        return msg;
    }

    /** A new or reconnected socket: adopt the server's room, then re-apply and re-send what was never acked. */
    hello(h: Hello): ClientOp[] {
        this.me = h.you;
        this.version = h.version;
        this.committedVersion = h.version;
        this.acked.clear();
        this.trail = trailPrune((h.trail ?? []).map((t) => ({ ...t, at: toMs(t.at) })), Date.now());
        this.presence(h.peers ?? []);
        const replay = [...this.pending.values()];
        this.pending.clear();
        this.log.reset(h.room);
        const out: ClientOp[] = [];
        for (const m of replay) {
            try {
                out.push(this.dispatch(stripTargets(m.op), "replayed", m.id));
            } catch {
                /* no longer applies to the server's room: dropped */
            }
        }
        return out;
    }

    ack(id: string, seqNo: number): void {
        const m = this.pending.get(id);
        if (!m) return;
        this.pending.delete(id);
        this.acked.set(seqNo, m.op);
        this.version = Math.max(this.version, seqNo);
    }

    /** A broadcast op: our own echo (skip, or apply the extra LWW removals) or someone else's (apply). */
    remoteOp(m: ServerOp, now: number = Date.now()): RemoteResult {
        if (m.touched?.length && m.by && (!this.me || m.by.address !== this.me.address)) this.trail = trailMerge(this.trail, m.touched, m.by, m.at === undefined ? now : toMs(m.at));
        const own = this.acked.get(m.seq);
        if (own) {
            this.acked.delete(m.seq);
            this.version = Math.max(this.version, m.version ?? m.seq);
            if (sameOp(own, m.op)) return { kind: "own", resync: false };
            if (m.op.type === "batch") {
                const extras = m.op.ops.filter((o) => !sameOp(o, own));
                if (extras.length === m.op.ops.length - 1) {
                    try {
                        let room = this.log.room;
                        for (const o of extras) room = apply(room, o);
                        this.adopt(room);
                        return { kind: "lww", resync: false };
                    } catch {
                        return { kind: "lww", resync: true };
                    }
                }
            }
            return { kind: "own", resync: true };
        }
        try {
            let inverse: Op | null = null;
            try {
                inverse = invert(this.log.room, m.op);
            } catch {
                /* not invertible here: it cannot become an undo step */
            }
            const room = apply(this.log.room, m.op);
            this.adopt(room);
            this.version = Math.max(this.version, m.version ?? m.seq);
            if (inverse) {
                this.recent.set(m.seq, { op: m.op, inverse });
                if (this.recent.size > 32) this.recent.delete(this.recent.keys().next().value!);
                const label = this.claims.get(m.seq);
                if (label !== undefined) {
                    this.claims.delete(m.seq);
                    this.pushUndo(m.seq, label);
                }
            }
            return { kind: "remote", resync: false };
        } catch {
            return { kind: "remote", resync: true };
        }
    }

    /**
     * Make the op the server applied as `seq` (an accepted Describe it proposal: one batch through the
     * sequencer) this client's newest undo step. The broadcast may arrive before or after the accept answer;
     * a claim that comes first waits for it. Returns true when the step is in place now.
     */
    claim(seq: number, label: string): boolean {
        if (this.recent.has(seq)) return this.pushUndo(seq, label);
        this.claims.set(seq, label);
        return false;
    }

    /** Only while it is still the newest change: undoing an older op after later ones would not invert cleanly. */
    private pushUndo(seq: number, label: string): boolean {
        const r = this.recent.get(seq);
        if (!r) return false;
        const newest = Math.max(...this.recent.keys());
        if (seq !== newest || this.pending.size) return false;
        this.log.past.push({ op: r.op, inverse: r.inverse, label, at: Date.now() });
        this.log.future.length = 0;
        return true;
    }

    /** Replace the room keeping the undo entries that still apply; redo is cleared. */
    private adopt(room: Room): void {
        this.log.room = room;
        this.log.future.length = 0;
        this.log.version++;
        pruneUndo(this.log);
    }

    /** `reject` / `room`: the server's copy replaces ours; in-flight ops will come back as broadcasts. */
    reset(room: Room, version: number): void {
        this.log.reset(room);
        this.version = version;
        this.pending.clear();
        this.acked.clear();
    }

    saved(version: number): void {
        this.committedVersion = Math.max(this.committedVersion, version);
    }

    presence(peers: Peer[]): void {
        this.peers = peers.filter((p) => !this.me || p.address !== this.me.address).map((p) => ({ ...p, lastSeen: toMs(p.lastSeen) }));
    }

    /** The HTTP fallback saved the whole room: nothing is pending any more. */
    flushed(): void {
        this.pending.clear();
        this.acked.clear();
    }
}

/* --------------------------------------------------------------------------------------------- trail */

export const TRAIL_MS = 60_000;
export const PEER_FRESH_MS = 5_000;
export const PEER_GONE_MS = 30_000;

/** Timestamps from the service are taken as epoch milliseconds; one that looks like seconds (chain etas,
 * or a server that sends `Date.now() / 1000`) is scaled once, where the message comes in. */
export const toMs = (t: number): number => (t < 1e11 ? t * 1000 : t);

export function trailMerge(trail: TrailEntry[], touched: string[], by: Who, at: number): TrailEntry[] {
    const keys = new Set(touched);
    return [...trail.filter((t) => !keys.has(t.key)), ...touched.map((key) => ({ key, by, at }))];
}

export const trailPrune = (trail: TrailEntry[], now: number): TrailEntry[] => trail.filter((t) => now - t.at < TRAIL_MS);

/** 1 just after the edit, 0 at TRAIL_MS. */
export function trailIntensity(at: number, now: number): number {
    const age = now - at;
    if (age <= 0) return 1;
    if (age >= TRAIL_MS) return 0;
    return 1 - age / TRAIL_MS;
}

/** 1 while fresh (≤ 5 s), fading to 0.25 at 30 s, null (gone) after. */
export function peerAlpha(lastSeen: number, now: number): number | null {
    const age = now - lastSeen;
    if (age <= PEER_FRESH_MS) return 1;
    if (age >= PEER_GONE_MS) return null;
    return 1 - (0.75 * (age - PEER_FRESH_MS)) / (PEER_GONE_MS - PEER_FRESH_MS);
}

/** A stable colour per admin address (FNV-1a over the lowercased address → a hue). */
export function colourFor(address: string): string {
    let h = 0x811c9dc5;
    for (const c of address.toLowerCase()) {
        h ^= c.charCodeAt(0);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    const hue = h % 360;
    return `hsl(${hue} 70% 60%)`;
}

export function ageText(at: number, now: number): string {
    const s = Math.max(0, Math.round((now - at) / 1000));
    if (s < 60) return `${s} s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ago`;
    return `${Math.floor(m / 60)} h ago`;
}

/* ----------------------------------------------------------------------------------------- reconnect */

export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 10_000;

/** 1 s, 2 s, 4 s, 8 s, 10 s, 10 s … */
export const nextBackoff = (prev: number | null): number => (prev === null || prev <= 0 ? BACKOFF_MIN_MS : Math.min(BACKOFF_MAX_MS, prev * 2));

export const wsUrl = (slug: string, loc: { protocol: string; host: string } = location): string => `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/ws?room=${encodeURIComponent(slug)}`;
