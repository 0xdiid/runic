// Conformance transcripts (docs/mvd/WORLD-EDITOR-BEHAVIOUR-SPEC.md §8.4): a recorded run of the simulator, the
// inputs (move, op, use, choose) and the events each produced, kept as world/tests/<quest>.transcript.json.
// `check` replays every transcript and fails (rule `transcript`) on the first step whose events differ; the Runic
// adapter (B6) and any later backend must reproduce them event for event. Each step also carries `text`, the
// one-line reading of §8.4, derived from the events (and compared too).
//
// Pure, like sim.ts: the editor's "Record this run" (B4) uses the same Driver.

import { freshPlayer, enterRoom, onMove, startItemOn, startOp, type Event, type Session, type SimOptions, type SimWorld, type Target, type TestPlayer } from "./sim.ts";
import type { Effect, Id, Tile } from "./types.ts";

export type Input =
    | { move: { from: Tile; to: Tile } }
    | { op: Target; label: string }
    | { use: Id; on: Target }
    | { choose: number };

export type TranscriptStep = { input: Input; text: string; events: Event[] };

/** world/tests/<name>.transcript.json */
export type Transcript = {
    schema: 1;
    /** the quest the run plays (informative; a transcript may touch several) */
    quest: Id;
    /** the room the run starts in, with a fresh player at `start` */
    room: string;
    start: Tile;
    note?: string;
    steps: TranscriptStep[];
};

/**
 * Plays inputs against a test player the way the editor's Play mode does: one session at a time. A move fires
 * area triggers (queued, played in order); an op or use starts a session (walking away from any open one); a
 * choose answers the open prompt. `input` returns the events until the player is idle or must choose.
 */
export class Driver {
    readonly w: SimWorld;
    readonly p: TestPlayer;
    private readonly opts: SimOptions;
    private tick = 0;
    private deadline: number | undefined;
    private readonly timed: boolean;
    // module-state: derived (Runic replays the saved player checkpoint and inputs to reconstruct this per-action interpreter state)
    private cur: Session | null = null;
    // module-state: derived (Runic replays the saved player checkpoint and inputs to reconstruct this per-action interpreter state)
    private queue: Session[] = [];

    constructor(w: SimWorld, p: TestPlayer, opts: SimOptions = {}, mode: "transcript" | "runtime" = "transcript") {
        this.w = w;
        this.p = p;
        this.opts = opts;
        this.timed = mode === "runtime";
    }

    get choosing(): boolean {
        return this.cur?.state === "choosing";
    }

    /** Absolute simulation tick at which a timed script may continue. */
    get waitingUntil(): number | undefined { return this.deadline; }

    private setTick(tick: number): void {
        if (!Number.isSafeInteger(tick) || tick < this.tick) throw new Error("Script ticks must be nonnegative, safe and monotonic.");
        this.tick = tick;
    }

    /** Resume at most one wait boundary; late delivery starts subsequent waits now. */
    resume(tick: number): Event[] {
        this.setTick(tick);
        if (this.deadline === undefined || tick < this.deadline) return [];
        this.deadline = undefined;
        return this.drain();
    }

    /** Runic room transitions use the same queued sessions and choice handling as editor inputs. */
    arrive(room: string, at: Tile, tick = 0): Event[] {
        this.setTick(tick);
        this.deadline = undefined;
        this.queue = enterRoom(this.w, this.p, room, at, this.opts);
        this.cur = this.queue.shift() ?? null;
        return this.drain();
    }

    input(i: Input, tick = 0): Event[] {
        this.setTick(tick);
        if ("choose" in i) {
            if (this.deadline !== undefined || !this.cur || this.cur.state !== "choosing") throw new Error(`choose ${i.choose}: there is no open choice`);
            this.cur.choose(i.choose);
            return this.drain();
        }
        this.deadline = undefined;
        this.cur = null;
        this.queue = [];
        if ("move" in i) {
            if (i.move.from.x !== this.p.at.x || i.move.from.y !== this.p.at.y) throw new Error(`move from ${i.move.from.x},${i.move.from.y}: the player is at ${this.p.at.x},${this.p.at.y}`);
            this.queue = onMove(this.w, this.p, i.move.to, this.opts);
        } else if ("op" in i) this.queue = [startOp(this.w, this.p, i.op, i.label, this.opts)];
        else this.queue = [startItemOn(this.w, this.p, i.use, i.on, this.opts)];
        this.cur = this.queue.shift() ?? null;
        return this.drain();
    }

    private drain(): Event[] {
        const out: Event[] = [];
        while (this.cur) {
            const e = this.cur.next();
            out.push(e);
            if (e.kind === "wait" && this.timed) {
                if (!Number.isSafeInteger(e.ticks) || e.ticks < 1 || !Number.isSafeInteger(this.tick + e.ticks))
                    throw new Error("Script wait must have a positive safe tick duration.");
                this.deadline = this.tick + e.ticks;
                break;
            }
            if (e.kind === "choose") break;
            if (e.kind === "end") this.cur = this.queue.shift() ?? null;
        }
        return out;
    }
}

// ---------------------------------------------------------------- the one-line reading (§8.4)

const q = (s: string) => `"${s}"`;
const tile = (t: Tile) => `${t.x},${t.y}`;
const targetName = (t: Target): string => t.placement ?? t.npc ?? t.item ?? t.ground ?? "?";
const label = (s: string) => (/\s/.test(s) ? q(s) : s);

function effectText(w: SimWorld, e: Effect): string {
    if ("give" in e) return `give ${e.give}${e.qty && e.qty !== 1 ? ` x${e.qty}` : ""}`;
    if ("take" in e) return `take ${e.take}${e.qty && e.qty !== 1 ? ` x${e.qty}` : ""}`;
    if ("set" in e) return e.to === true ? `set ${e.set}` : `set ${e.set}=${e.to}`;
    if ("add" in e) return `add ${e.add} ${e.by >= 0 ? "+" : ""}${e.by}`;
    if ("stage" in e) return `stage ${e.stage}=${e.to}`;
    if ("complete" in e) {
        const r = w.world.quests.get(e.complete)?.rewards;
        const parts = [...(r?.questPoints ? [`+${r.questPoints} QP`] : []), ...(r?.xp ?? []).map((x) => `+${x.amount} ${x.skill} XP`), ...(r?.items ?? []).map((x) => `+${x.qty ?? 1} ${x.item}`)];
        return `complete ${e.complete}${parts.length ? ` (${parts.join(", ")})` : ""}`;
    }
    if ("xp" in e) return `xp ${e.xp} +${e.amount}`;
    if ("swap" in e) return `swap ${e.swap}→${e.to ?? "nothing"}`;
    if ("spawn" in e) return `spawn ${e.spawn} at ${tile(e.at)}${e.qty && e.qty !== 1 ? ` x${e.qty}` : ""}`;
    return `call ${e.call}`;
}

function eventText(w: SimWorld, e: Event): string | null {
    switch (e.kind) {
        case "say":
            return `${e.who === "player" ? "You" : (w.world.npcs.get(e.who)?.name ?? e.who)}: ${q(e.lines.join(" "))}`;
        case "message":
            return `message ${q(e.lines.join(" "))}`;
        case "show":
            return `show ${e.item} ${q(e.text)}`;
        case "choose":
            return `choose[${e.options.map((o) => `${o.index} ${q(o.text)}`).join(", ")}]`;
        case "effects":
            return e.applied.map((x) => effectText(w, x)).join("; ");
        case "rejected":
            return `rejected (${e.reason})`;
        case "trigger":
            return e.on === "arrive" ? `arrive (${e.trigger})` : `${e.on} ${e.zone ?? e.trigger}`;
        case "wait":
            return `wait ${e.ticks}`;
        case "end":
            return null;
    }
}

export function inputText(i: Input): string {
    if ("move" in i) return `move ${tile(i.move.from)}→${tile(i.move.to)}`;
    if ("op" in i) return `op ${targetName(i.op)} ${label(i.label)}`;
    if ("use" in i) return `use ${i.use} on ${targetName(i.on)}`;
    return `choose ${i.choose}`;
}

/** One step as a line of §8.4: the input, then each event, three spaces apart. */
export function stepText(w: SimWorld, input: Input, events: Event[]): string {
    return [inputText(input), ...events.map((e) => eventText(w, e)).filter((s): s is string => s !== null)].join("   ");
}

// ---------------------------------------------------------------- record and replay

/** Inputs as a recorder takes them: a move names only where it goes (the driver knows where the player is). */
export type RecordInput = { move: Tile } | { op: Target; label: string } | { use: Id; on: Target } | { choose: number };

/** Record a run from a fresh player at `start` in `room`. */
export function recordTranscript(w: SimWorld, head: { quest: Id; room: string; start: Tile; note?: string }, inputs: RecordInput[]): Transcript {
    const d = new Driver(w, freshPlayer(w, head.room, head.start));
    const steps = inputs.map((r): TranscriptStep => {
        const input: Input = "move" in r ? { move: { from: { ...d.p.at }, to: { x: r.move.x, y: r.move.y } } } : r;
        const events = d.input(input);
        return { input, text: stepText(w, input, events), events };
    });
    return { schema: 1, quest: head.quest, room: head.room, start: { ...head.start }, ...(head.note !== undefined ? { note: head.note } : {}), steps };
}

/** A recorded transcript's inputs, for re-recording. */
export const recordInputs = (t: Transcript): RecordInput[] => t.steps.map((s) => ("move" in s.input ? { move: s.input.move.to } : s.input));

/** JSON with sorted keys, for comparing events however the file was written. */
function canon(v: unknown): string {
    const sort = (x: unknown): unknown => {
        if (Array.isArray(x)) return x.map(sort);
        if (x !== null && typeof x === "object") return Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, sort((x as Record<string, unknown>)[k])]));
        return x;
    };
    return JSON.stringify(sort(v));
}

export type ReplayResult = { ok: boolean; steps: number; mismatch?: { step: number; message: string } };

/** Replay a transcript: every step's events (and its text) must be exactly what the simulator produces now. */
export function replayTranscript(w: SimWorld, t: Transcript): ReplayResult {
    if (!w.rooms[t.room]) return { ok: false, steps: 0, mismatch: { step: 0, message: `no room "${t.room}" with content` } };
    const d = new Driver(w, freshPlayer(w, t.room, t.start));
    for (let i = 0; i < t.steps.length; i++) {
        const s = t.steps[i];
        let events: Event[];
        try {
            events = d.input(s.input);
        } catch (err) {
            return { ok: false, steps: i, mismatch: { step: i, message: `step ${i + 1} (${inputText(s.input)}): ${(err as Error).message}` } };
        }
        if (canon(events) !== canon(s.events)) {
            const got = stepText(w, s.input, events);
            return { ok: false, steps: i, mismatch: { step: i, message: `step ${i + 1} (${inputText(s.input)}) differs: expected ${s.text === got ? canon(s.events) : s.text} but the simulator gives ${s.text === got ? canon(events) : got}` } };
        }
        const text = stepText(w, s.input, events);
        if (text !== s.text) return { ok: false, steps: i, mismatch: { step: i, message: `step ${i + 1}: its text is "${s.text}", the events read "${text}"` } };
    }
    return { ok: true, steps: t.steps.length };
}
