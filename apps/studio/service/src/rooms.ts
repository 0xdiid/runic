// The live rooms: one in-memory copy per slug (the file plus unsaved edits), the op sequencer (ops apply in
// arrival order; last-writer-wins per tile: a solid footprint or wall edge placed over an earlier one removes
// it in the same batch), the "edited by" trail, and write batching (the file is written `commitIdleMs` after
// the last edit).

import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { HttpError, type RoomState, type RoomSummary } from "../../src/api-types.ts";
import type { Library } from "../../src/model/library.ts";
import { isEdgeShape } from "../../src/model/library.ts";
import { apply, type Op } from "../../src/model/ops.ts";
import { EXTERIOR_MAX, MIN_SIZE, newRoom, SLUG_RE, tileKey, type Placement, type Room } from "../../src/model/room.ts";
import { footprintTiles, isSolid, shapeOf } from "../../src/model/rules.ts";
import { parseRoom, serializeRoom } from "../../src/model/serialize.ts";
import { inGameFile, publishedFile, roomFile, validateRoomShape } from "../../../../packages/world-authoring/src/room.ts";
import type { Logger } from "./log.ts";

export type Editor = { address: string; label: string };
export type OpRequest = { id?: string; op: Op; base?: number; target?: unknown };
export type OpResult = { id?: string; seq: number } | { id?: string; reason: string };
export type Applied = { slug: string; seq: number; version: number; op: Op; by: Editor; at: number; touched: string[] };
export type TrailEntry = { key: string; by: Editor; at: number };

export type RoomEntry = {
    slug: string;
    room: Room;
    version: number;
    seq: number;
    pending: Array<{ op: Op; by: Editor; at: number }>;
    timer: ReturnType<typeof setTimeout> | null;
    trail: Map<string, TrailEntry>;
    writing: Promise<void> | null;
    /** extra words for the next save's log line (e.g. "region allocated") */
    labels: string[];
};

export type StoreOptions = {
    roomsDir: string;
    loadLibrary: () => Promise<Library>;
    commitIdleMs: number;
    log: Logger;
    now?: () => number;
};

/** Schema issues of a room against world-authoring's room.schema.json, as text; empty when it is valid. */
export function validateRoom(room: unknown): string[] {
    return validateRoomShape(room).map((i) => `${i.path || "/"} ${i.message}`.trim());
}

/**
 * A room no longer matching the game's approved copy: with an approved copy in the game it is live, or
 * "edited" once the working copy differs (still "review" when those edits were sent for review).
 */
export function worldState(room: Room, published: Room | null): RoomState {
    if (!published) return room.status;
    if (serializeRoom({ ...room, status: published.status }) === serializeRoom(published)) return "live";
    return room.status === "review" ? "review" : "edited";
}


/** `place plant ×3, move, set narration` from a batch of ops (≤ 72 chars). */
export function summarize(ops: Op[]): string {
    const counts = new Map<string, number>();
    const label = (op: Op): string[] => {
        switch (op.type) {
            case "place":
            case "insert":
                return [`place ${op.placement.object}`];
            case "remove":
                return ["remove"];
            case "move":
                return ["move"];
            case "rotate":
                return ["rotate"];
            case "setShape":
                return ["reshape"];
            case "setFloor":
                return ["paint floor"];
            case "setFloorDefault":
                return ["floor default"];
            case "setShell":
                return ["shell"];
            case "setBoundary":
                return [`boundary ${op.boundary ?? "default"}`];
            case "setOutdoor":
                return [op.outdoor ? "outdoor" : "indoor"];
            case "setHeights":
                return ["heights"];
            case "setFlags":
                return ["walk-through"];
            case "setSpawn":
                return ["spawn"];
            case "setSpecial":
                return [op.special ? `special ${op.key}` : `remove special ${op.key}`];
            case "setNarration":
                return ["narration"];
            case "addExit":
            case "insertExit":
            case "setExit":
                return ["exits"];
            case "removeExit":
                return ["remove exit"];
            case "setNotes":
                return ["notes"];
            case "setName":
                return ["rename"];
            case "setStatus":
                return [`status ${op.status}`];
            case "setUnreachableOk":
                return ["unreachable list"];
            case "resize":
                return [`size ${op.w}×${op.h}`];
            case "setVista":
                return [op.vista ? "vista" : "no vista"];
            case "batch":
                return op.ops.flatMap(label);
        }
    };
    for (const op of ops) for (const l of label(op)) counts.set(l, (counts.get(l) ?? 0) + 1);
    const parts = [...counts].map(([l, n]) => (n > 1 ? `${l} ×${n}` : l));
    let s = parts.join(", ");
    if (!s) s = "edit";
    if (s.length > 72) s = s.slice(0, 69).replace(/,?\s*\S*$/, "") + "…";
    return s;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Tiles an op touches (the trail and the per-tile conflict rule). */
export function touchedTiles(before: Room, op: Op, lib: Library): string[] {
    const tiles = new Set<string>();
    const fp = (p: Placement) => {
        for (const t of footprintTiles(p, lib)) tiles.add(tileKey(t.x, t.y));
    };
    switch (op.type) {
        case "place":
        case "insert":
            fp(op.placement);
            break;
        case "remove":
        case "rotate":
        case "setShape":
        case "setFlags":
            if (before.placements[op.index]) fp(before.placements[op.index]);
            break;
        case "move":
            if (before.placements[op.index]) {
                fp(before.placements[op.index]);
                fp({ ...before.placements[op.index], x: op.x, y: op.y });
            }
            break;
        case "setFloor":
            for (const t of op.tiles) tiles.add(t.key);
            break;
        case "setHeights":
            for (const t of op.tiles) tiles.add(t.key);
            break;
        case "setSpawn":
            tiles.add(tileKey(op.spawn.x, op.spawn.y));
            tiles.add(tileKey(before.spawn.x, before.spawn.y));
            break;
        case "setSpecial": {
            const s = op.special ?? before.specials[op.key];
            if (s) {
                tiles.add(tileKey(s.x, s.y));
                for (const t of s.tiles ?? []) tiles.add(tileKey(t.x, t.y));
            }
            break;
        }
        case "addExit":
        case "insertExit":
            tiles.add(tileKey(op.exit.x, op.exit.y));
            break;
        case "setExit":
            tiles.add(tileKey(op.exit.x, op.exit.y));
            if (before.exits[op.index]) tiles.add(tileKey(before.exits[op.index].x, before.exits[op.index].y));
            break;
        case "removeExit":
            if (before.exits[op.index]) tiles.add(tileKey(before.exits[op.index].x, before.exits[op.index].y));
            break;
        case "batch": {
            let cur = before;
            for (const o of op.ops) {
                for (const t of touchedTiles(cur, o, lib)) tiles.add(t);
                cur = apply(cur, o);
            }
            break;
        }
        default:
            break;
    }
    return [...tiles];
}

/**
 * Last-writer-wins per tile: the placements of `room` the new placement `p` (which will sit at `selfIndex`,
 * -1 for an append) displaces: same-footprint solids, or an edge piece on the same tile and edge.
 */
export function conflicts(room: Room, lib: Library, p: Placement, selfIndex: number): number[] {
    const out: number[] = [];
    const pShape = shapeOf(p, lib);
    const edge = isEdgeShape(pShape);
    const solid = !edge && isSolid(p, lib);
    if (!edge && !solid) return out;
    const mine = edge ? new Set([tileKey(p.x, p.y)]) : new Set(footprintTiles(p, lib).map((t) => tileKey(t.x, t.y)));
    room.placements.forEach((q, i) => {
        if (i === selfIndex) return;
        const qShape = shapeOf(q, lib);
        if (edge) {
            if (isEdgeShape(qShape) && q.x === p.x && q.y === p.y && (q.rot & 3) === (p.rot & 3)) out.push(i);
            return;
        }
        if (isEdgeShape(qShape) || !isSolid(q, lib)) return;
        if (footprintTiles(q, lib).some((t) => mine.has(tileKey(t.x, t.y)))) out.push(i);
    });
    return out;
}

/** Rewrite an index op whose index moved: find `target` in the current array. */
export function relocate(room: Room, op: Op, target: unknown): Op {
    if (target === undefined) return op;
    switch (op.type) {
        case "remove":
        case "rotate":
        case "move":
        case "setShape":
        case "setFlags": {
            if (same(room.placements[op.index], target)) return op;
            const i = room.placements.findIndex((p) => same(p, target));
            if (i < 0) throw new Error("the placement this edit refers to is gone");
            return { ...op, index: i };
        }
        case "setExit":
        case "removeExit": {
            if (same(room.exits[op.index], target)) return op;
            const i = room.exits.findIndex((e) => same(e, target));
            if (i < 0) throw new Error("the exit this edit refers to is gone");
            return { ...op, index: i };
        }
        default:
            return op;
    }
}

/** The op as the sequencer applies it: index relocation, then LWW removals folded into a batch. */
export function resolveOp(room: Room, lib: Library, req: OpRequest): Op {
    const op = relocate(room, req.op, req.target);
    const withLww = (placement: Placement, selfIndex: number, final: Op): Op => {
        const gone = conflicts(room, lib, placement, selfIndex).sort((a, b) => b - a);
        if (!gone.length) return final;
        const removes: Op[] = gone.map((index) => ({ type: "remove", index }));
        let adjusted = final;
        if (final.type === "move" || final.type === "insert") {
            const shift = gone.filter((g) => g < final.index).length;
            adjusted = { ...final, index: final.index - shift };
        }
        return { type: "batch", ops: [...removes, adjusted] };
    };
    switch (op.type) {
        case "place":
            return withLww(op.placement, -1, op);
        case "insert":
            return withLww(op.placement, -1, op);
        case "move": {
            const cur = room.placements[op.index];
            if (!cur) throw new RangeError(`placement index ${op.index} out of range`);
            return withLww({ ...cur, x: op.x, y: op.y }, op.index, op);
        }
        default:
            return op;
    }
}

export class RoomStore extends EventEmitter {
    readonly rooms = new Map<string, RoomEntry>();
    private readonly now: () => number;
    private lib: Library | null = null;

    readonly o: StoreOptions;

    constructor(o: StoreOptions) {
        super();
        this.o = o;
        this.now = o.now ?? Date.now;
    }

    // ------------------------------------------------------------------ loading

    roomFile(slug: string): string {
        return roomFile(this.o.roomsDir, slug);
    }

    private readFile(slug: string): Room | null {
        const f = this.roomFile(slug);
        if (!existsSync(f)) return null;
        return parseRoom(readFileSync(f, "utf8"));
    }

    async init(): Promise<void> {
        this.lib = await this.o.loadLibrary();
        if (existsSync(this.o.roomsDir)) for (const d of readdirSync(this.o.roomsDir)) if (SLUG_RE.test(d) && existsSync(this.roomFile(d))) this.load(d);
        this.o.log({ msg: "rooms loaded", rooms: [...this.rooms.keys()] });
    }

    load(slug: string): RoomEntry | undefined {
        const room = this.readFile(slug);
        if (!room) return undefined;
        const prev = this.rooms.get(slug);
        const entry: RoomEntry = prev ?? { slug, room, version: 0, seq: 0, pending: [], timer: null, trail: new Map(), writing: null, labels: [] };
        entry.room = room;
        entry.version++;
        this.rooms.set(slug, entry);
        if (prev) this.emit("room", { slug, room, version: entry.version });
        return entry;
    }

    /** After `check` wrote the region (and maybe regions.json) into the room's dir: adopt it, keep the edits. */
    async adoptDisk(slug: string): Promise<boolean> {
        const e = this.rooms.get(slug);
        if (!e) return false;
        const disk = this.readFile(slug);
        if (!disk) return false;
        let changed = false;
        if (disk.region && !same(disk.region, e.room.region)) {
            e.room = { ...e.room, region: disk.region };
            changed = true;
        }
        if (changed) {
            e.version++;
            this.emit("room", { slug, room: e.room, version: e.version });
            this.schedule(e, { address: "0x0000000000000000000000000000000000000000", label: "check" }, { type: "setNotes", notes: e.room.notes ?? "" }, "region allocated");
        }
        return changed;
    }

    /** The room's state in the game: its file's status, or live / edited against the approved copy. */
    state(slug: string): RoomState {
        return worldState(this.get(slug).room, this.published(slug));
    }

    list(): RoomSummary[] {
        return [...this.rooms.values()]
            .sort((a, b) => a.slug.localeCompare(b.slug))
            .map((e) => {
                const f = this.roomFile(e.slug);
                return {
                    slug: e.slug,
                    name: e.room.name,
                    size: e.room.size,
                    status: { state: this.state(e.slug) },
                    updatedAt: new Date(e.pending.length ? e.pending[e.pending.length - 1].at : existsSync(f) ? statSync(f).mtimeMs : this.now()).toISOString(),
                    exits: e.room.exits.length,
                    placements: e.room.placements.length,
                    pending: e.pending.length,
                    version: e.version,
                };
            });
    }

    get(slug: string): RoomEntry {
        const e = this.rooms.get(slug);
        if (!e) throw new HttpError(404, `no room "${slug}"`);
        return e;
    }

    has(slug: string): boolean {
        return this.rooms.has(slug);
    }

    // ------------------------------------------------------------------ editing

    async create(opts: { slug: string; name: string; w: number; h: number; floor: string; shell: string }, by: Editor): Promise<Room> {
        if (!SLUG_RE.test(opts.slug)) throw new HttpError(400, `bad slug "${opts.slug}" (lowercase letters, digits, dashes)`);
        if (this.rooms.has(opts.slug) || existsSync(this.roomFile(opts.slug))) throw new HttpError(409, `room "${opts.slug}" exists`);
        const w = Math.floor(opts.w), h = Math.floor(opts.h);
        if (!(w >= MIN_SIZE && h >= MIN_SIZE && w <= EXTERIOR_MAX && h <= EXTERIOR_MAX)) throw new HttpError(400, `size must be ${MIN_SIZE}..${EXTERIOR_MAX} by ${MIN_SIZE}..${EXTERIOR_MAX}`);
        const room = newRoom(opts.slug, opts.name.trim() || opts.slug, w, h, opts.floor, opts.shell);
        const errors = validateRoom(room);
        if (errors.length) throw new HttpError(400, "room fails the schema", errors);
        const entry: RoomEntry = { slug: opts.slug, room, version: 1, seq: 0, pending: [], timer: null, trail: new Map(), writing: null, labels: [] };
        this.rooms.set(opts.slug, entry);
        this.write(entry, `new room "${room.name}" ${w}×${h} by ${by.label}`);
        return entry.room;
    }

    /**
     * Apply ops in order; each is acked with its seq or rejected; applied ops are emitted as "op". `label`
     * leads the next save's log line (an accepted "Describe it" proposal: "Describe it: …").
     */
    applyOps(slug: string, reqs: OpRequest[], by: Editor, label?: string): { results: OpResult[]; version: number } {
        const e = this.get(slug);
        const lib = this.lib;
        if (!lib) throw new HttpError(503, "library not loaded");
        const results: OpResult[] = [];
        for (const req of reqs) {
            try {
                if (!req.op || typeof req.op !== "object" || typeof (req.op as Op).type !== "string") throw new Error("not an op");
                const op = resolveOp(e.room, lib, req);
                const before = e.room;
                const next = apply(before, op);
                const errors = validateRoom(next);
                if (errors.length) throw new Error(`fails the schema: ${errors.join("; ")}`);
                const touched = touchedTiles(before, op, lib);
                e.room = next;
                e.version++;
                e.seq++;
                const at = this.now();
                for (const key of touched) e.trail.set(key, { key, by, at });
                if (e.trail.size > 500) for (const k of [...e.trail.keys()].slice(0, e.trail.size - 500)) e.trail.delete(k);
                e.pending.push({ op, by, at });
                results.push({ id: req.id, seq: e.seq });
                this.emit("op", { slug, seq: e.seq, version: e.version, op, by, at, touched } satisfies Applied);
            } catch (err) {
                results.push({ id: req.id, reason: (err as Error).message });
            }
        }
        if (reqs.length) this.schedule(e, by, undefined, label && results.some((r) => "seq" in r) ? label : undefined);
        return { results, version: e.version };
    }

    /** Replace the whole room (PUT): validated, written through the same batching. */
    replace(slug: string, room: Room, by: Editor): Room {
        const e = this.get(slug);
        if (room.slug !== slug) throw new HttpError(400, `slug in body (${room.slug}) does not match ${slug}`);
        const errors = validateRoom(room);
        if (errors.length) throw new HttpError(400, "room fails the schema", errors);
        const canonical = parseRoom(serializeRoom(room));
        if (same(canonical, e.room)) return e.room;
        e.room = canonical;
        e.version++;
        e.seq++;
        const at = this.now();
        e.pending.push({ op: { type: "setNotes", notes: canonical.notes ?? "" }, by, at }); // a marker; the summary reads "edit"
        this.emit("room", { slug, room: e.room, version: e.version });
        this.schedule(e, by, undefined, "replace");
        return e.room;
    }

    /** Record a save for a change outside the room file (generated objects accepted with an AI proposal). */
    touch(slug: string, by: Editor, label?: string): void {
        const e = this.get(slug);
        // a marker op only when nothing else is pending (it must not add a history line)
        this.schedule(e, by, e.pending.length ? undefined : { type: "setNotes", notes: e.room.notes ?? "" }, label);
    }

    /** Library rows the sequencer did not know at start (generated objects accepted since). */
    addLibraryObjects(objects: Library["objects"]): void {
        if (!this.lib) return;
        const have = new Set(this.lib.objects.map((o) => o.key));
        this.lib = { ...this.lib, objects: [...this.lib.objects, ...objects.filter((o) => !have.has(o.key))] };
    }

    // ------------------------------------------------------------------ the game's copy (world-authoring inGameFile)

    inGame(): string[] {
        const f = inGameFile(this.o.roomsDir);
        return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as string[]) : [];
    }

    /** The approved copy of a room the game has, or null. */
    published(slug: string): Room | null {
        const f = publishedFile(this.o.roomsDir, slug);
        return this.inGame().includes(slug) && existsSync(f) ? parseRoom(readFileSync(f, "utf8")) : null;
    }

    writePublished(slug: string, room: Room): void {
        writeFileSync(publishedFile(this.o.roomsDir, slug), serializeRoom({ ...room, status: "draft" }));
    }

    /** An in-world edit the world already shows: the approved copy takes it too, so the next build keeps it. */
    mirrorPublished(slug: string, op: Op): void {
        const pub = this.published(slug);
        if (!pub || !this.lib) return;
        try {
            this.writePublished(slug, apply(pub, resolveOp(pub, this.lib, { op })));
        } catch (err) {
            this.o.log({ msg: "published copy kept", slug, err: (err as Error).message });
        }
    }

    /** Approve a room in review: its working copy becomes the game's copy, and the working copy a draft again. */
    async publish(slug: string, by: Editor): Promise<Room> {
        await this.flush(slug);
        const e = this.get(slug);
        if (e.room.status !== "review") throw new HttpError(409, `"${slug}" is not in review: ask for a review first`);
        this.setStatus(slug, "draft", by);
        await this.flush(slug);
        this.writePublished(slug, e.room);
        const list = this.inGame();
        if (!list.includes(slug)) writeFileSync(inGameFile(this.o.roomsDir), JSON.stringify([...list, slug], null, 2) + "\n");
        this.o.log({ msg: "published", slug, by: by.label });
        this.emit("saved", { slug, version: e.version });
        return e.room;
    }

    setStatus(slug: string, status: Room["status"], by: Editor): void {
        const e = this.get(slug);
        if (e.room.status === status) return;
        this.applyOps(slug, [{ op: { type: "setStatus", status } }], by);
    }

    trail(slug: string): TrailEntry[] {
        const e = this.get(slug);
        const cutoff = this.now() - 10 * 60_000;
        for (const [k, t] of e.trail) if (t.at < cutoff) e.trail.delete(k);
        return [...e.trail.values()];
    }

    // ------------------------------------------------------------------ writes

    private schedule(e: RoomEntry, by: Editor, extraOp?: Op, label?: string): void {
        if (extraOp) e.pending.push({ op: extraOp, by, at: this.now() });
        if (label) e.labels.push(label);
        if (e.timer) clearTimeout(e.timer);
        e.timer = setTimeout(() => void this.flush(e.slug).catch((err) => this.o.log({ msg: "save failed", slug: e.slug, err: (err as Error).message })), this.o.commitIdleMs);
        e.timer.unref?.();
    }

    async flush(slug: string): Promise<void> {
        const e = this.get(slug);
        if (e.timer) {
            clearTimeout(e.timer);
            e.timer = null;
        }
        if (e.writing) await e.writing.catch(() => {});
        if (!e.pending.length) return;
        const ops = e.pending.map((p) => p.op);
        const editors = [...new Map(e.pending.map((p) => [p.by.address.toLowerCase(), p.by] as const)).values()];
        const labels = e.labels;
        e.labels = [];
        const summary = [...labels, summarize(ops)].filter((s, i, a) => s && a.indexOf(s) === i).join(", ");
        const pending = e.pending;
        e.pending = [];
        e.writing = (async () => this.write(e, `${summary} by ${editors.map((e) => e.label).join(", ")}`))();
        try {
            await e.writing;
        } catch (err) {
            e.pending = [...pending, ...e.pending];
            throw err;
        } finally {
            e.writing = null;
        }
    }

    private write(e: RoomEntry, summary: string): void {
        const f = this.roomFile(e.slug);
        mkdirSync(path.dirname(f), { recursive: true });
        writeFileSync(f, serializeRoom(e.room));
        this.o.log({ msg: "saved", slug: e.slug, summary });
        this.emit("saved", { slug: e.slug, version: e.version });
    }

    /** Write every room's pending edits; rejects naming each room that could not be written. */
    async flushAll(): Promise<void> {
        const failed: string[] = [];
        for (const slug of this.rooms.keys()) {
            try {
                await this.flush(slug);
            } catch (err) {
                failed.push(`${slug}: ${(err as Error).message}`);
            }
        }
        if (failed.length) throw new Error(`could not save ${failed.length === 1 ? "a room" : `${failed.length} rooms`}: ${failed.join("; ")}`);
    }
}
