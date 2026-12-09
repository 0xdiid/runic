import { countInventory, planExchange, planQuestCompletion } from "@runic/kit/exchange";
// The behaviour simulator (docs/mvd/WORLD-EDITOR-BEHAVIOUR-SPEC.md §8.2): a pure interpreter of world format 2.
// It plays ops, item-ons, conversations and area triggers against a test player, one event at a time, and is the
// conformance reference for every other interpreter (the Runic adapter, a backend): they must reproduce its
// transcripts (§8.4, content/transcript.ts) event for event.
//
// Pure: no Node or DOM API, no randomness, no clock. It imports only the format's types and script.ts, so the
// editor, the builder service and `check` (the completion search, content/search.ts) all run the same code.
//
// The conformance contract (§8.2, with the B2 notes of §11.2):
// - `do` is atomic: every effect applies to a draft of the player; if any fails (a `take` of something not
//   carried, a count past its max, a step on a finished quest, …) nothing applies, `rejected` is emitted and the
//   script stops. Each `produce` unit commits an exchange, XP and auxiliary effects with the same draft guarantee.
// - `if` is evaluated when it is reached, against the state at that moment.
// - `choose` hides the options whose `if` is false; the shown options are numbered 1..n in authored order.
// - A trigger's `once` flag is set when its session ends (after `run`), as one more `effects` event.
// - `echo` defaults to true: the chosen text is said by the player.
// - `say` lines wrap at 48 characters (wrapLines); game messages are not wrapped.
// - `wait` is an event counted in ticks, never slept.

import { wrapLines } from "@runic/kit/chatbox";
import { meetsCondition } from "@runic/kit/conditions";
import { scriptOf, stepEffects } from "./script.ts";
import type { Body, Choice, Condition, Conversation, Effect, Id, ItemOn, ObjectKey, Op, Quest, RoomContent, Recipe, Script, SkillKey, Tile, Trigger, VarId, World } from "./types.ts";

// ---------------------------------------------------------------- inputs and state

/** One room the simulator can play: its content, and (optionally) its placements' object keys. */
export type SimRoom = { content: RoomContent; placements?: Record<Id, ObjectKey> };
/** The world the simulator plays: world/ and every room with content (the spec's `WorldPack`, as loaded). */
export type SimWorld = { world: World; rooms: Record<string, SimRoom> };

/** A quest's state for a player: not started (null), at a step, or finished. */
export type QuestState = Id | "done" | null;

/** The test player (§8.2), with what effects can change beyond the spec's sketch (B2 notes). */
export type TestPlayer = {
    /** levels */
    skills: Record<SkillKey, number>;
    /** item -> count (absent: none) */
    carried: Record<Id, number>;
    /** flags are 0/1 */
    vars: Record<VarId, number>;
    quests: Record<Id, QuestState>;
    at: Tile;
    room: string;
    /** XP gained (levels do not follow XP in the simulator) */
    xp: Record<SkillKey, number>;
    questPoints: number;
    /** "<room>/<placement id>" -> the object it shows for this player (null: removed) */
    swaps: Record<string, ObjectKey | null>;
    /** ground items spawned for this player, keyed "<room>/<item>@<x>,<y>" */
    ground: Record<string, { room: string; item: Id; x: number; y: number; qty: number }>;
    /** content ground items this player has taken: "<room>/<spawn id>" */
    taken: string[];
    /** items worn (the format has no equip effect yet; the test player strip may set it) */
    worn: Id[];
};

/** What an op or item-on is aimed at, in the player's room: a placement, a person (spawn id), a carried item, a ground item. */
export type Target = { placement?: Id; npc?: Id; item?: Id; ground?: string };

export type Event =
    | { kind: "say"; who: string; lines: string[] }
    | { kind: "message"; lines: string[] }
    | { kind: "show"; item: Id; text: string }
    | { kind: "choose"; prompt: number; options: Array<{ index: number; text: string }>; title?: string }
    | { kind: "effects"; applied: Effect[] }
    | { kind: "rejected"; reason: string }
    | { kind: "trigger"; trigger: Id; on: Trigger["on"]; zone?: Id }
    | { kind: "wait"; ticks: number }
    | { kind: "end" };

/** One op, conversation or trigger in progress. */
export interface Session {
    /** advance one step: the next event (after the session ends, `end` again) */
    next(): Event;
    /** answer the current prompt with a shown option's index (1..n); throws when there is no prompt or no such option */
    choose(index: number): void;
    /** "choosing": a `choose` event was returned and awaits an answer */
    readonly state: "running" | "choosing" | "ended";
}

export type SimOptions = {
    /** Live runtime supplies shared depletion. Offline simulation treats resources
     * as replenished between successful units, like its immediate wait handling. */
    claimResource?: (room: string, id: string, respawn: number) => string | null;
    /** Pure, deterministic derivation of storage-backed facts. May mutate only this private player.
     * Runs on transaction drafts before guards and after each effect; replay calls it again. */
    derivePlayer?: (player: TestPlayer) => void;
    /** called on entering each node: the script's location (as check.ts names it) and the node */
    trace?: (at: string, node: string) => void;
};

/** The longest run of steps that show nothing before the simulator calls it a loop (the `dead-loop` rule's runtime twin). */
export const MAX_SILENT_STEPS = 10_000;

// ---------------------------------------------------------------- the fresh player

/** A fresh player: every world skill at 1 (hitpoints 10), nothing carried, nothing remembered, no quest started. */
export function freshPlayer(w: SimWorld, room: string, at: Tile): TestPlayer {
    const skills: Record<string, number> = {};
    for (const k of Object.keys(w.world.manifest?.skills ?? {})) skills[k] = k === "hitpoints" ? 10 : 1;
    const quests: Record<string, QuestState> = {};
    for (const id of w.world.quests.keys()) quests[id] = null;
    return { skills, carried: {}, vars: {}, quests, at: { ...at }, room, xp: {}, questPoints: 0, swaps: {}, ground: {}, taken: [], worn: [] };
}

/** A deep copy (the player is plain data). */
export const clonePlayer = (p: TestPlayer): TestPlayer => JSON.parse(JSON.stringify(p)) as TestPlayer;

// ---------------------------------------------------------------- conditions

const stepIndex = (q: Quest, s: QuestState | undefined): number => (s === null || s === undefined ? -1 : s === "done" ? q.steps.length : q.steps.findIndex((x) => x.id === s));

export function holds(w: SimWorld, p: TestPlayer, c: Condition): boolean {
    return meetsCondition({
        level: (skill: string) => p.skills[skill] ?? 1,
        count: (item: string, worn: boolean) => worn ? p.worn.filter(id => id === item).length : p.carried[item] ?? 0,
        quest: (id: string) => {
            const quest = w.world.quests.get(id);
            if (!quest) return undefined;
            const current = stepIndex(quest, p.quests[id]);
            return {
                started: current >= 0,
                done: p.quests[id] === "done",
                compare: (stage: string) => {
                    const target = quest.steps.findIndex(step => step.id === stage);
                    return target < 0 ? undefined : current - target;
                },
            };
        },
        variable: (id: string) => p.vars[id] ?? 0,
        questPoints: () => p.questPoints,
    }, c);
}

// ---------------------------------------------------------------- effects: one transaction

/** Apply one effect to a draft; a reason when it fails. */
function apply(w: SimWorld, d: TestPlayer, e: Effect, room: string | null): string | null {
    const world = w.world;
    if ("give" in e || "take" in e) {
        const giving = "give" in e, item = giving ? e.give : e.take;
        const quantity = e.qty ?? 1;
        if (giving && !world.items.has(item)) return `no item "${item}"`;
        const entry = { item, quantity };
        const plan = planExchange(countInventory(), d.carried, giving ? [] : [entry], giving ? [entry] : []);
        if (!plan.ok) {
            if (plan.reason === "missing-items") return `"${item}" is not carried${quantity > 1 ? ` (${quantity} needed, ${d.carried[item] ?? 0} carried)` : ""}`;
            return `invalid item exchange for "${item}": ${plan.reason}`;
        }
        d.carried = plan.value;
        return null;
    }
    if ("set" in e) {
        d.vars[e.set] = typeof e.to === "boolean" ? (e.to ? 1 : 0) : e.to;
        return null;
    }
    if ("add" in e) {
        const v = (d.vars[e.add] ?? 0) + e.by;
        const max = world.vars.get(e.add)?.max;
        if (v < 0) return `"${e.add}" would go below 0`;
        if (max !== undefined && v > max) return `"${e.add}" would pass its max ${max}`;
        d.vars[e.add] = v;
        return null;
    }
    if ("stage" in e) {
        const q = world.quests.get(e.stage);
        if (!q) return `no quest "${e.stage}"`;
        if (!q.steps.some((s) => s.id === e.to)) return `quest "${e.stage}" has no step "${e.to}"`;
        const cur = d.quests[e.stage] ?? null;
        if (cur === "done") return `"${q.name}" is already finished`;
        if (cur === null && q.requires && !q.requires.every((c) => holds(w, d, c))) return `"${q.name}" is not offered to this player (its requires do not hold)`;
        d.quests[e.stage] = e.to;
        return null;
    }
    if ("complete" in e) {
        const q = world.quests.get(e.complete);
        if (!q) return `no quest "${e.complete}"`;
        const plan = planQuestCompletion(countInventory(), d.carried, {
            completed: d.quests[e.complete] === "done", questPoints: d.questPoints,
        }, {
            questPoints: q.rewards.questPoints,
            items: (q.rewards.items ?? []).map(item => ({ item: item.item, quantity: item.qty ?? 1 })),
            xp: q.rewards.xp,
        });
        if (!plan.ok) return plan.reason === "already-completed" ? `"${q.name}" is already finished` : `invalid reward for "${q.name}": ${plan.reason}`;
        d.quests[e.complete] = "done";
        d.questPoints = plan.questPoints;
        d.carried = plan.inventory;
        for (const xp of plan.xp) d.xp[xp.skill] = (d.xp[xp.skill] ?? 0) + xp.amount;
        return null;
    }
    if ("xp" in e) {
        const total = (d.xp[e.xp] ?? 0) + e.amount;
        if (!Number.isFinite(e.amount) || e.amount < 0 || !Number.isFinite(total)) return 'Invalid XP amount';
        if (world.manifest && !world.manifest.skills[e.xp]) return `no skill "${e.xp}"`;
        d.xp[e.xp] = total;
        return null;
    }
    if ("swap" in e) {
        if (room === null) return `swap "${e.swap}" outside a room`;
        d.swaps[`${room}/${e.swap}`] = e.to;
        return null;
    }
    if ("spawn" in e) {
        if (room === null) return `spawn "${e.spawn}" outside a room`;
        if (!world.items.has(e.spawn)) return `no item "${e.spawn}"`;
        const key = `${room}/${e.spawn}@${e.at.x},${e.at.y}`;
        const g = d.ground[key];
        d.ground[key] = { room, item: e.spawn, x: e.at.x, y: e.at.y, qty: (g?.qty ?? 0) + (e.qty ?? 1) };
        return null;
    }
    // call: a registered hook (policy); the simulator records it and changes nothing
    return null;
}

/** Run effects as one transaction on the player: all apply, or none and the reason. */
export function transact(w: SimWorld, p: TestPlayer, effects: Effect[], room: string | null, opts: SimOptions = {}): string | null {
    const d = clonePlayer(p);
    opts.derivePlayer?.(d);
    for (const e of effects) {
        const why = apply(w, d, e, room);
        if (why !== null) return why;
        opts.derivePlayer?.(d);
    }
    Object.assign(p, d);
    return null;
}

/** Plan the recipe exchange before any auxiliary effects, then commit the whole unit. */
export function produce(w: SimWorld, p: TestPlayer, recipe: Recipe, room: string | null, opts: SimOptions = {}): string | null {
    const draft = clonePlayer(p);
    opts.derivePlayer?.(draft);
    if (recipe.requires && !holds(w, draft, recipe.requires)) return 'Production requirements do not hold';
    if ([...(recipe.exchange.take ?? []), ...(recipe.exchange.give ?? [])].some(item => !w.world.items.has(item.item)))
        return 'Production references an unknown item';
    const plan = planExchange(countInventory(), draft.carried, recipe.exchange.take ?? [], recipe.exchange.give ?? []);
    if (!plan.ok) return `Production exchange failed: ${plan.reason}`;
    draft.carried = plan.value;
    const xp = recipe.xp ?? [];
    if (xp.some(entry => !Number.isFinite(entry.amount) || entry.amount < 0
        || !Number.isFinite((draft.xp[entry.skill] ?? 0) + entry.amount))) return 'Invalid production XP';
    const why = transact(w, draft, [...xp.map(entry => ({ xp: entry.skill, amount: entry.amount })), ...(recipe.effects ?? [])], room, opts);
    if (why !== null) return why;
    if (recipe.resource) {
        if (room === null) return 'Resource production requires a room';
        const { id, respawn } = recipe.resource;
        if (typeof id !== "string" || !id || !Number.isSafeInteger(respawn) || respawn < 1) return 'Invalid resource declaration';
        const denied = opts.claimResource?.(room, id, respawn);
        if (denied) return denied;
    }
    Object.assign(p, draft);
    return null;
}

// ---------------------------------------------------------------- sessions

type Frame = {
    script: Script;
    node: string;
    pc: number;
    /** the script's location, as check.ts names it */
    at: string;
    /** who "npc" is: the conversation's speaker, or the person whose op this is (null: none) */
    speaker: string | null;
    conversation: boolean;
    /** the room the script runs in (swap, spawn, room conversations); null: none */
    room: string | null;
};

const lineList = (v: string | string[]): string[] => (Array.isArray(v) ? v : [v]);

class Run implements Session {
    private readonly w: SimWorld;
    private readonly p: TestPlayer;
    private readonly opts: SimOptions;
    // module-state: derived (Runic replays the saved player checkpoint and inputs to reconstruct this per-action interpreter state)
    private f: Frame | null;
    // module-state: derived (Runic replays the saved player checkpoint and inputs to reconstruct this per-action interpreter state)
    private readonly q: Event[];
    // module-state: derived (Runic replays the saved player checkpoint and inputs to reconstruct this per-action interpreter state)
    private shown: Array<{ index: number; choice: Choice }> | null = null;
    // module-state: derived (Runic replays the saved player checkpoint and inputs to reconstruct this per-action interpreter state)
    private prompts = 0;
    /** Reconstructed by continuation replay; never persisted as a closure. */
    private production: { remaining: number; ready: boolean } | undefined;
    // module-state: derived (Runic replays the saved player checkpoint and inputs to reconstruct this per-action interpreter state)
    private ended = false;
    private readonly onEnd: (() => Event[]) | undefined;
    // module-state: derived (Runic replays the saved player checkpoint and inputs to reconstruct this per-action interpreter state)
    private first: (() => Event[]) | undefined;

    constructor(w: SimWorld, p: TestPlayer, frame: Frame | null, pre: Event[], opts: SimOptions, onEnd?: () => Event[], first?: () => Event[]) {
        this.w = w;
        this.p = p;
        this.f = frame;
        this.q = [...pre];
        this.opts = opts;
        this.onEnd = onEnd;
        this.first = first;
        if (frame) this.enter(frame.node);
    }

    get state(): Session["state"] {
        if (this.shown) return "choosing";
        return this.ended && !this.q.length ? "ended" : "running";
    }

    next(): Event {
        if (this.first) {
            // an action that runs when the session is first advanced, not when it is made (a pick-up)
            this.q.push(...this.first());
            this.first = undefined;
        }
        if (this.q.length) return this.q.shift()!;
        if (this.shown) throw new Error("the session is waiting for a choice");
        let silent = 0;
        while (this.f && !this.q.length) {
            if (++silent > MAX_SILENT_STEPS) this.reject(`${MAX_SILENT_STEPS} steps without showing anything: the script loops`);
            else this.step();
        }
        if (this.q.length) return this.q.shift()!;
        if (!this.ended) {
            this.ended = true;
            this.q.push(...(this.onEnd?.() ?? []), { kind: "end" });
            return this.q.shift()!;
        }
        return { kind: "end" };
    }

    choose(index: number): void {
        if (!this.shown) throw new Error("there is no choice to answer");
        if (this.q.length) throw new Error("read the events before answering");
        const o = this.shown.find((x) => x.index === index);
        if (!o) throw new Error(`option ${index} is not shown (${this.shown.map((x) => x.index).join(", ")})`);
        this.shown = null;
        if (o.choice.echo !== false) this.q.push({ kind: "say", who: "player", lines: wrapLines(o.choice.text) });
        if (o.choice.goto !== undefined) this.jump(o.choice.goto);
    }

    private enter(node: string): void {
        if (this.f) this.opts.trace?.(this.f.at, node);
    }

    private jump(node: string): void {
        const f = this.f!;
        f.node = node;
        f.pc = 0;
        this.enter(node);
    }

    private reject(reason: string): void {
        this.q.push({ kind: "rejected", reason });
        this.f = null;
    }

    private step(): void {
        const f = this.f!;
        const steps = f.script.nodes[f.node];
        if (!steps) return this.reject(`no node "${f.node}" in this script`);
        if (f.pc >= steps.length) {
            this.f = null; // a node that runs out ends the session (nodes have no order to fall into)
            return;
        }
        const s = steps[f.pc++];
        if ("say" in s) {
            const who = s.who ?? (f.speaker !== null ? "npc" : "player");
            const speaker = who === "npc" ? (f.speaker ?? "npc") : who;
            this.q.push({ kind: "say", who: speaker, lines: lineList(s.say).flatMap((l) => wrapLines(l)) });
            return;
        }
        if ("message" in s) return void this.q.push({ kind: "message", lines: lineList(s.message) });
        if ("show" in s) return void this.q.push({ kind: "show", item: s.show, text: s.text });
        if ("choose" in s) {
            const shown = s.choose.filter((c) => !c.if || holds(this.w, this.p, c.if)).map((choice, i) => ({ index: i + 1, choice }));
            if (!shown.length) return; // every option hidden: nothing to ask, the node goes on
            this.shown = shown;
            this.q.push({ kind: "choose", prompt: ++this.prompts, options: shown.map((x) => ({ index: x.index, text: x.choice.text })), ...(s.title !== undefined ? { title: s.title } : {}) });
            return;
        }
        if ("produce" in s) {
            const recipe = s.produce, count = recipe.count ?? 1, interval = recipe.interval ?? 0;
            if (!Number.isSafeInteger(count) || count < 1 || count > 1000 || !Number.isSafeInteger(interval) || interval < 0 || interval > 100)
                return this.reject('Invalid production count or interval');
            const unit = this.production ?? { remaining: count, ready: interval === 0 };
            if (recipe.requires && !holds(this.w, this.p, recipe.requires)) return this.reject('Production requirements do not hold');
            if (!unit.ready) {
                unit.ready = true;
                this.production = unit;
                f.pc--;
                this.q.push({ kind: "wait", ticks: interval });
                return;
            }
            const why = produce(this.w, this.p, recipe, f.room, this.opts);
            if (why !== null) return this.reject(why);
            unit.remaining--;
            this.production = unit.remaining > 0 ? { remaining: unit.remaining, ready: interval === 0 } : undefined;
            if (this.production) f.pc--;
            this.q.push({ kind: "effects", applied: stepEffects(s) });
            return;
        }
        if ("do" in s) {
            const why = transact(this.w, this.p, s.do, f.room, this.opts);
            if (why !== null) return this.reject(why);
            this.q.push({ kind: "effects", applied: s.do });
            return;
        }
        if ("if" in s) {
            const t = holds(this.w, this.p, s.if) ? s.then : s.else;
            if (t !== undefined) this.jump(t);
            return;
        }
        if ("goto" in s) return this.jump(s.goto);
        if ("play" in s) {
            const c = conversation(this.w, s.play, f.room);
            if (!c) return this.reject(`no conversation "${s.play}"`);
            this.f = { script: c.conv, node: c.conv.start, pc: 0, at: c.at, speaker: c.conv.speaker ?? f.speaker, conversation: true, room: f.room };
            this.enter(c.conv.start);
            return;
        }
        if ("wait" in s) return void this.q.push({ kind: "wait", ticks: s.wait });
    }
}

/** A conversation by id: the room's own first, then world/dialogue. */
function conversation(w: SimWorld, id: Id, room: string | null): { conv: Conversation; at: string } | null {
    const own = room !== null ? w.rooms[room]?.content.dialogue?.[id] : undefined;
    if (own) return { conv: own, at: `rooms/${room}/content.json $.dialogue.${id}` };
    const shared = w.world.dialogue.get(id);
    return shared ? { conv: shared, at: `world/dialogue/${id}.json $` } : null;
}

/** A session that only says why nothing happens. */
const refused = (w: SimWorld, p: TestPlayer, reason: string, opts: SimOptions): Session => new Run(w, p, null, [{ kind: "rejected", reason }], opts);

/** The frame of a body (`at` names the body, as check.ts does). */
function bodyFrame(w: SimWorld, body: Body, at: string, room: string | null, speaker: string | null): Frame | string {
    const script = scriptOf(body);
    if (script) return { script, node: script.start, pc: 0, at, speaker, conversation: false, room };
    const ref = body as { dialogue: Id; node?: string };
    const c = conversation(w, ref.dialogue, room);
    if (!c) return `no conversation "${ref.dialogue}"`;
    return { script: c.conv, node: ref.node ?? c.conv.start, pc: 0, at: c.at, speaker: c.conv.speaker ?? speaker, conversation: true, room };
}

/** An op or item-on: its gate (`if` + `otherwise`), then its body. */
function gated(w: SimWorld, p: TestPlayer, op: Op | ItemOn, at: string, room: string | null, speaker: string | null, opts: SimOptions): Session {
    if (op.if && !holds(w, p, op.if)) return new Run(w, p, null, op.otherwise !== undefined ? [{ kind: "message", lines: [op.otherwise] }] : [], opts);
    const frame = bodyFrame(w, op.run, `${at}.run`, room, speaker);
    return typeof frame === "string" ? refused(w, p, frame, opts) : new Run(w, p, frame, [], opts);
}

const content = (w: SimWorld, room: string): RoomContent | undefined => w.rooms[room]?.content;

/** Is a ground item there for this player: a content spawn id (its `if` holds, not taken) or a spawned key ("<room>/<item>@<x>,<y>"). */
function groundItem(w: SimWorld, p: TestPlayer, key: string): { item: Id; qty: number } | null {
    if (key.includes("@")) {
        const g = p.ground[key];
        return g && g.room === p.room ? { item: g.item, qty: g.qty } : null;
    }
    const g = content(w, p.room)?.items?.[key];
    if (!g || p.taken.includes(`${p.room}/${key}`) || (g.if && !holds(w, p, g.if))) return null;
    return { item: g.item, qty: g.qty ?? 1 };
}

/** Is a person (spawn id) here for this player. */
function person(w: SimWorld, p: TestPlayer, spawn: Id) {
    const s = content(w, p.room)?.npcs?.[spawn];
    if (!s || (s.if && !holds(w, p, s.if))) return null;
    const def = w.world.npcs.get(s.npc);
    return def ? { spawn: s, def } : null;
}

/** Start an op (a menu action, by its label) on a target in the player's room. "Talk-to" on a person plays their conversation; "Take" on a ground item picks it up. */
export function startOp(w: SimWorld, p: TestPlayer, target: Target, label: string, opts: SimOptions = {}): Session {
    const room = p.room;
    const base = `rooms/${room}/content.json $`;
    if (target.placement !== undefined) {
        const b = content(w, room)?.objects?.[target.placement];
        const i = b?.ops?.findIndex((o) => o.label === label) ?? -1;
        if (!b || i < 0) return refused(w, p, `${target.placement} has no "${label}" here`, opts);
        return gated(w, p, b.ops![i], `${base}.objects.${target.placement}.ops[${i}]`, room, null, opts);
    }
    if (target.npc !== undefined) {
        const who = person(w, p, target.npc);
        if (!who) return refused(w, p, `${target.npc} is not here`, opts);
        if (label === "Talk-to") {
            const talk = who.spawn.talk ?? who.def.talk;
            if (talk === undefined) return refused(w, p, `${who.def.name} has nothing to say`, opts);
            const frame = bodyFrame(w, { dialogue: talk }, "", room, who.def.id);
            return typeof frame === "string" ? refused(w, p, frame, opts) : new Run(w, p, frame, [], opts);
        }
        const i = who.def.ops?.findIndex((o) => o.label === label) ?? -1;
        if (i < 0) return refused(w, p, `${who.def.name} has no "${label}"`, opts);
        return gated(w, p, who.def.ops![i], `world/npcs/${who.def.id}.json $.ops[${i}]`, room, who.def.id, opts);
    }
    if (target.item !== undefined) {
        if (!(p.carried[target.item] > 0)) return refused(w, p, `"${target.item}" is not carried`, opts);
        const def = w.world.items.get(target.item);
        const i = def?.ops?.findIndex((o) => o.label === label) ?? -1;
        if (!def || i < 0) return refused(w, p, `"${target.item}" has no "${label}"`, opts);
        return gated(w, p, def.ops![i], `world/items/${def.id}.json $.ops[${i}]`, room, null, opts);
    }
    if (target.ground !== undefined) {
        const g = groundItem(w, p, target.ground);
        if (!g) return refused(w, p, `${target.ground} is not here`, opts);
        if (label !== "Take") return refused(w, p, `a ground item only has "Take"`, opts);
        const pick: Effect[] = [{ give: g.item, ...(g.qty !== 1 ? { qty: g.qty } : {}) }];
        const key = target.ground;
        // picking up is one transaction: the item is carried and the ground item gone, together
        const take = (): Event[] => {
            const d = clonePlayer(p);
            const why = apply(w, d, pick[0], room);
            if (why !== null) return [{ kind: "rejected", reason: why }];
            if (key.includes("@")) delete d.ground[key];
            else d.taken.push(`${room}/${key}`);
            opts.derivePlayer?.(d);
            Object.assign(p, d);
            return [{ kind: "effects", applied: pick }];
        };
        return new Run(w, p, null, [], opts, undefined, take);
    }
    return refused(w, p, "no target", opts);
}

/** Use a carried item on a target in the player's room. No matching entry: "Nothing interesting happens." */
export function startItemOn(w: SimWorld, p: TestPlayer, item: Id, target: Target, opts: SimOptions = {}): Session {
    const room = p.room;
    if (!(p.carried[item] > 0)) return refused(w, p, `"${item}" is not carried`, opts);
    const nothing = () => new Run(w, p, null, [{ kind: "message", lines: ["Nothing interesting happens."] }], opts);
    if (target.placement !== undefined) {
        const list = content(w, room)?.objects?.[target.placement]?.itemOn ?? [];
        const i = list.findIndex((x) => x.item === item);
        return i < 0 ? nothing() : gated(w, p, list[i], `rooms/${room}/content.json $.objects.${target.placement}.itemOn[${i}]`, room, null, opts);
    }
    if (target.npc !== undefined) {
        const who = person(w, p, target.npc);
        if (!who) return refused(w, p, `${target.npc} is not here`, opts);
        const list = who.def.itemOn ?? [];
        const i = list.findIndex((x) => x.item === item);
        return i < 0 ? nothing() : gated(w, p, list[i], `world/npcs/${who.def.id}.json $.itemOn[${i}]`, room, who.def.id, opts);
    }
    if (target.item !== undefined) {
        if (!(p.carried[target.item] > 0)) return refused(w, p, `"${target.item}" is not carried`, opts);
        for (const [a, b] of [[item, target.item], [target.item, item]]) {
            const list = w.world.items.get(a)?.on ?? [];
            const i = list.findIndex((x) => x.item === b);
            if (i >= 0) return gated(w, p, list[i], `world/items/${a}.json $.on[${i}]`, room, null, opts);
        }
        return nothing();
    }
    return refused(w, p, "no target", opts);
}

// ---------------------------------------------------------------- areas

const inZone = (z: { x0: number; y0: number; x1: number; y1: number }, t: Tile) => t.x >= z.x0 && t.x <= z.x1 && t.y >= z.y0 && t.y <= z.y1;

/**
 * A trigger's session if it fires for this player now (its `if` holds and its `once` flag is not set), else null.
 * It opens with a `trigger` event and, when it has `once`, ends by setting the flag.
 */
export function fireTrigger(w: SimWorld, p: TestPlayer, room: string, id: Id, opts: SimOptions = {}): Session | null {
    const t = content(w, room)?.triggers?.[id];
    if (!t) return null;
    if (t.if && !holds(w, p, t.if)) return null;
    if (t.once !== undefined && (p.vars[t.once] ?? 0) !== 0) return null;
    const pre: Event[] = [{ kind: "trigger", trigger: id, on: t.on, ...(t.zone !== undefined ? { zone: t.zone } : {}) }];
    const frame = bodyFrame(w, t.run, `rooms/${room}/content.json $.triggers.${id}.run`, room, null);
    const once = t.once;
    const onEnd = once === undefined ? undefined : (): Event[] => {
        const set: Effect[] = [{ set: once, to: true }];
        const why = transact(w, p, set, room, opts);
        return [why === null ? { kind: "effects", applied: set } : { kind: "rejected", reason: why }];
    };
    if (typeof frame === "string") return new Run(w, p, null, [...pre, { kind: "rejected", reason: frame }], opts, onEnd);
    return new Run(w, p, frame, pre, opts, onEnd);
}

/**
 * The player steps from where they are to `to` (one move as the client reports it): the area triggers it fires,
 * in the content's order. Zones are compared at the two ends of the move.
 */
export function onMove(w: SimWorld, p: TestPlayer, to: Tile, opts: SimOptions = {}): Session[] {
    const from = p.at;
    p.at = { x: to.x, y: to.y };
    const c = content(w, p.room);
    const out: Session[] = [];
    for (const [id, t] of Object.entries(c?.triggers ?? {})) {
        const z = t.zone !== undefined ? c?.zones?.[t.zone] : undefined;
        if (!z || t.on === "arrive") continue;
        const fires = t.on === "enter" ? inZone(z, to) && !inZone(z, from) : inZone(z, from) && !inZone(z, to);
        if (!fires) continue;
        const s = fireTrigger(w, p, p.room, id, opts);
        if (s) out.push(s);
    }
    return out;
}

/** The player arrives in a room at a tile: its `arrive` triggers, then `enter` triggers of zones that hold the tile. */
export function enterRoom(w: SimWorld, p: TestPlayer, room: string, at: Tile, opts: SimOptions = {}): Session[] {
    p.room = room;
    p.at = { x: at.x, y: at.y };
    const c = content(w, room);
    const out: Session[] = [];
    for (const want of ["arrive", "enter"] as const) {
        for (const [id, t] of Object.entries(c?.triggers ?? {})) {
            if (t.on !== want) continue;
            if (want === "enter") {
                const z = t.zone !== undefined ? c?.zones?.[t.zone] : undefined;
                if (!z || !inZone(z, at)) continue;
            }
            const s = fireTrigger(w, p, room, id, opts);
            if (s) out.push(s);
        }
    }
    return out;
}

/** What this player sees in a room: the people (spawn ids), ground items (spawn ids and spawned keys) and swaps. */
export function visible(w: SimWorld, p: TestPlayer, room: string): { npcs: Id[]; items: string[]; swaps: Record<Id, ObjectKey | null> } {
    const c = content(w, room);
    const npcs = Object.keys(c?.npcs ?? {}).filter((id) => {
        const s = c!.npcs![id];
        return !s.if || holds(w, p, s.if);
    });
    const items = Object.keys(c?.items ?? {}).filter((id) => {
        const g = c!.items![id];
        return !p.taken.includes(`${room}/${id}`) && (!g.if || holds(w, p, g.if));
    });
    for (const [key, g] of Object.entries(p.ground)) if (g.room === room) items.push(key);
    const swaps: Record<Id, ObjectKey | null> = {};
    for (const [key, to] of Object.entries(p.swaps)) if (key.startsWith(`${room}/`)) swaps[key.slice(room.length + 1)] = to;
    return { npcs, items, swaps };
}
