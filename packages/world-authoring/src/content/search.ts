// The quest-completion search (docs/mvd/WORLD-EDITOR-BEHAVIOUR-SPEC.md §9.2, rule `quest-complete`): breadth
// first over the abstract player state from a fresh player, with the simulator (sim.ts) as the only judge of what
// an action does. A move is one whole action as a player makes it: an op, a use of an item, a conversation played
// to its end along one sequence of choices (or walked away from at a prompt), walking into an area, or training a
// trainable skill to a level some condition names. States are hashed; the first state with the quest finished
// gives the shortest path. Past the bound the answer is `unknown`, never a pass.
//
// Pure and deterministic (no clock, no randomness): moves are tried in a fixed order (people, objects, ground
// items, carried items, areas, training; rooms by slug; content in file order), so the path is stable. The bound
// is a state count, not a time (B2 notes).

import { scriptOf, stepEffects } from "./script.ts";
import { clonePlayer, fireTrigger, freshPlayer, holds, startItemOn, startOp, visible, type Session, type SimOptions, type SimWorld, type Target, type TestPlayer } from "./sim.ts";
import type { Body, Condition, Id, Script, SkillKey, Tile } from "./types.ts";

export type Move =
    | { kind: "op"; room: string; target: Target; label: string; choices: number[] }
    | { kind: "use"; room: string; item: Id; target: Target; choices: number[] }
    | { kind: "walk"; room: string; trigger: Id; choices: number[] }
    | { kind: "train"; skill: SkillKey; level: number };

export type PathStep = { move: Move; text: string };

export type SearchResult =
    | { quest: Id; status: "complete"; path: PathStep[]; states: number }
    | { quest: Id; status: "impossible"; reason: string; furthest: Id | null; states: number }
    | { quest: Id; status: "unknown"; reason: string; states: number };

export type SearchOptions = {
    /** states explored before the answer is `unknown` (default 200k, §9.2) */
    maxStates?: number;
    /** where the fresh player starts (default: the first room with content, at 0,0; position does not matter to the search) */
    start?: { room: string; at: Tile };
    /** choices one conversation may take before the player walks away (default 8) */
    maxChoices?: number;
};

export const MAX_STATES = 200_000;
const MAX_EVENTS = 2_000;

// ---------------------------------------------------------------- the abstract state

/** The state the search hashes: quest steps, vars, carried counts, skill levels, quest points, ground items. Position, XP and swaps are not read by any condition, so they are left out. */
export function stateKey(p: TestPlayer): string {
    const nz = (r: Record<string, number>) => Object.keys(r).filter((k) => r[k] !== 0).sort().map((k) => `${k}=${r[k]}`).join(",");
    const quests = Object.keys(p.quests).filter((k) => p.quests[k] !== null).sort().map((k) => `${k}=${p.quests[k]}`).join(",");
    const ground = Object.keys(p.ground).sort().map((k) => `${k}=${p.ground[k].qty}`).join(",");
    return [quests, nz(p.vars), nz(p.carried), nz(p.skills), p.questPoints, ground, [...p.taken].sort().join(","), [...p.worn].sort().join(",")].join("|");
}

// ---------------------------------------------------------------- moves

/** Every level a condition anywhere names, per skill (what training aims at). */
function skillThresholds(w: SimWorld): Map<SkillKey, number[]> {
    const out = new Map<SkillKey, Set<number>>();
    const cond = (c: Condition | undefined) => {
        if (!c) return;
        if ("all" in c) return c.all.forEach(cond);
        if ("any" in c) return c.any.forEach(cond);
        if ("not" in c) return cond(c.not);
        if ("skill" in c) (out.get(c.skill) ?? out.set(c.skill, new Set()).get(c.skill)!).add(c.level);
    };
    for (const s of allScripts(w)) {
        cond(s.gate);
        for (const steps of Object.values(s.script.nodes)) for (const st of steps) {
            if ("if" in st) cond(st.if);
            if ("produce" in st) cond(st.produce.requires);
            if ("choose" in st) st.choose.forEach((c) => cond(c.if));
        }
    }
    for (const r of Object.values(w.rooms)) {
        for (const n of Object.values(r.content.npcs ?? {})) cond(n.if);
        for (const g of Object.values(r.content.items ?? {})) cond(g.if);
        for (const t of Object.values(r.content.triggers ?? {})) cond(t.if);
    }
    for (const q of w.world.quests.values()) (q.requires ?? []).forEach(cond);
    return new Map([...out].map(([k, v]) => [k, [...v].sort((a, b) => a - b)]));
}

const trainable = (w: SimWorld, skill: SkillKey) => w.world.manifest?.skills[skill]?.trainable !== false;

/** The moves open to a player in a state, in the fixed order. */
function movesFor(w: SimWorld, p: TestPlayer, rooms: string[], thresholds: Map<SkillKey, number[]>): Move[] {
    const out: Move[] = [];
    const carried = Object.keys(p.carried).filter((k) => p.carried[k] > 0).sort();
    for (const room of rooms) {
        const c = w.rooms[room].content;
        const seen = { ...p, room } as TestPlayer;
        const v = visible(w, seen, room);
        for (const id of v.npcs) {
            const def = w.world.npcs.get(c.npcs![id].npc);
            if (!def) continue;
            if ((c.npcs![id].talk ?? def.talk) !== undefined) out.push({ kind: "op", room, target: { npc: id }, label: "Talk-to", choices: [] });
            for (const op of def.ops ?? []) out.push({ kind: "op", room, target: { npc: id }, label: op.label, choices: [] });
            for (const on of def.itemOn ?? []) if (carried.includes(on.item)) out.push({ kind: "use", room, item: on.item, target: { npc: id }, choices: [] });
        }
        for (const [id, b] of Object.entries(c.objects ?? {})) {
            for (const op of b.ops ?? []) out.push({ kind: "op", room, target: { placement: id }, label: op.label, choices: [] });
            for (const on of b.itemOn ?? []) if (carried.includes(on.item)) out.push({ kind: "use", room, item: on.item, target: { placement: id }, choices: [] });
        }
        for (const g of v.items) out.push({ kind: "op", room, target: { ground: g }, label: "Take", choices: [] });
    }
    const here = rooms[0];
    for (const item of carried) {
        const def = w.world.items.get(item);
        for (const op of def?.ops ?? []) out.push({ kind: "op", room: here, target: { item }, label: op.label, choices: [] });
        for (const on of def?.on ?? []) if (carried.includes(on.item)) out.push({ kind: "use", room: here, item, target: { item: on.item }, choices: [] });
    }
    for (const room of rooms) for (const id of Object.keys(w.rooms[room].content.triggers ?? {})) out.push({ kind: "walk", room, trigger: id, choices: [] });
    for (const [skill, levels] of thresholds) {
        if (!trainable(w, skill)) continue;
        for (const level of levels) if ((p.skills[skill] ?? 1) < level) out.push({ kind: "train", skill, level });
    }
    return out;
}

function startMove(w: SimWorld, p: TestPlayer, m: Exclude<Move, { kind: "train" }>, opts: SimOptions): Session | null {
    p.room = m.room;
    if (m.kind === "op") return startOp(w, p, m.target, m.label, opts);
    if (m.kind === "use") return startItemOn(w, p, m.item, m.target, opts);
    return fireTrigger(w, p, m.room, m.trigger, opts);
}

/** Every outcome of a move: one per sequence of choices, plus walking away at each prompt. */
function outcomes(w: SimWorld, base: TestPlayer, m: Move, maxChoices: number, opts: SimOptions): Array<{ move: Move; p: TestPlayer }> {
    if (m.kind === "train") {
        const p = clonePlayer(base);
        p.skills[m.skill] = m.level;
        return [{ move: m, p }];
    }
    const out: Array<{ move: Move; p: TestPlayer }> = [];
    const stack: number[][] = [[]];
    while (stack.length) {
        const prefix = stack.pop()!;
        const p = clonePlayer(base);
        const s = startMove(w, p, m, opts);
        if (!s) continue;
        let used = 0;
        for (let n = 0; n < MAX_EVENTS; n++) {
            const e = s.next();
            if (e.kind === "end") {
                out.push({ move: { ...m, choices: prefix }, p });
                break;
            }
            if (e.kind !== "choose") continue;
            if (used < prefix.length) {
                s.choose(prefix[used++]);
                continue;
            }
            out.push({ move: { ...m, choices: prefix }, p }); // walks away at the prompt
            if (prefix.length < maxChoices) for (const o of [...e.options].reverse()) stack.push([...prefix, o.index]);
            break;
        }
    }
    return out;
}

// ---------------------------------------------------------------- words

/** A condition in words, for reasons. */
export function describeCondition(w: SimWorld, c: Condition): string {
    if ("all" in c) return c.all.map((x) => describeCondition(w, x)).join(" and ");
    if ("any" in c) return `(${c.any.map((x) => describeCondition(w, x)).join(" or ")})`;
    if ("not" in c) return `not ${describeCondition(w, c.not)}`;
    if ("skill" in c) return `${w.world.manifest?.skills[c.skill]?.name ?? c.skill} ${c.level}+`;
    if ("has" in c) return `carries ${c.has}${c.qty && c.qty > 1 ? ` x${c.qty}` : ""}`;
    if ("quest" in c) {
        const k = (["done", "at", "from", "before", "started"] as const).find((x) => c[x] !== undefined) ?? "started";
        const v = c[k];
        return typeof v === "boolean" ? `${c.quest} ${v ? "" : "not "}${k}` : `${c.quest} ${k} ${v}`;
    }
    if ("flag" in c) return c.is === false ? `not ${c.flag}` : c.flag;
    if ("var" in c) return `${c.var}${c.eq !== undefined ? ` = ${c.eq}` : ""}${c.min !== undefined ? ` >= ${c.min}` : ""}${c.max !== undefined ? ` <= ${c.max}` : ""}`;
    return `${c.questPoints}+ quest points`;
}

function moveText(w: SimWorld, m: Move): string {
    const name = (room: string, t: Target) => {
        if (t.npc !== undefined) {
            const s = w.rooms[room]?.content.npcs?.[t.npc];
            return (s && w.world.npcs.get(s.npc)?.name) ?? t.npc;
        }
        return t.placement ?? t.item ?? t.ground ?? "?";
    };
    const ch = (c: number[]) => (c.length ? ` (choose ${c.join(", ")})` : "");
    if (m.kind === "op") return `${m.label} ${name(m.room, m.target)}${ch(m.choices)}`;
    if (m.kind === "use") return `Use ${m.item} on ${name(m.room, m.target)}${ch(m.choices)}`;
    if (m.kind === "walk") {
        const t = w.rooms[m.room].content.triggers![m.trigger];
        return `${t.on === "arrive" ? `Arrive in ${m.room}` : `Walk ${t.on === "enter" ? "into" : "out of"} ${t.zone}`}${ch(m.choices)}`;
    }
    return `Train ${w.world.manifest?.skills[m.skill]?.name ?? m.skill} to ${m.level}`;
}

// ---------------------------------------------------------------- every script, for reasons

type ScriptInfo = { at: string; script: Script; what: string; gate?: Condition };

function allScripts(w: SimWorld): ScriptInfo[] {
    const out: ScriptInfo[] = [];
    const add = (at: string, body: Body, what: string, gate?: Condition) => {
        const s = scriptOf(body);
        if (s) out.push({ at, script: s, what, gate });
    };
    for (const [id, d] of w.world.dialogue) out.push({ at: `world/dialogue/${id}.json $`, script: d, what: `conversation "${id}"${d.speaker ? ` (${w.world.npcs.get(d.speaker)?.name ?? d.speaker})` : ""}` });
    for (const [id, n] of w.world.npcs) {
        (n.ops ?? []).forEach((op, i) => add(`world/npcs/${id}.json $.ops[${i}].run`, op.run, `"${op.label}" on ${n.name}`, op.if));
        (n.itemOn ?? []).forEach((op, i) => add(`world/npcs/${id}.json $.itemOn[${i}].run`, op.run, `${op.item} used on ${n.name}`, op.if));
    }
    for (const [id, it] of w.world.items) {
        (it.ops ?? []).forEach((op, i) => add(`world/items/${id}.json $.ops[${i}].run`, op.run, `"${op.label}" on ${id}`, op.if));
        (it.on ?? []).forEach((op, i) => add(`world/items/${id}.json $.on[${i}].run`, op.run, `${id} used on ${op.item}`, op.if));
    }
    for (const room of Object.keys(w.rooms).sort()) {
        const c = w.rooms[room].content;
        const base = `rooms/${room}/content.json $`;
        for (const [id, b] of Object.entries(c.objects ?? {})) {
            (b.ops ?? []).forEach((op, i) => add(`${base}.objects.${id}.ops[${i}].run`, op.run, `"${op.label}" on ${id}`, op.if));
            (b.itemOn ?? []).forEach((op, i) => add(`${base}.objects.${id}.itemOn[${i}].run`, op.run, `${op.item} used on ${id}`, op.if));
        }
        for (const [id, t] of Object.entries(c.triggers ?? {})) add(`${base}.triggers.${id}.run`, t.run, `trigger "${id}"`, t.if);
        for (const [id, d] of Object.entries(c.dialogue ?? {})) out.push({ at: `${base}.dialogue.${id}`, script: d, what: `conversation "${id}"` });
    }
    return out;
}

/** Leaves of a condition (has, skill, quest, flag, var, questPoints). */
function leaves(c: Condition): Condition[] {
    if ("all" in c) return c.all.flatMap(leaves);
    if ("any" in c) return c.any.flatMap(leaves);
    if ("not" in c) return leaves(c.not);
    return [c];
}

/** Why the quest stops: the effects that would move it on, where they are, and the conditions on the way that never held. */
function explain(w: SimWorld, quest: Id, states: TestPlayer[], visited: Set<string>): { reason: string; furthest: Id | null } {
    const q = w.world.quests.get(quest)!;
    let furthest = -1;
    for (const p of states) {
        const s = p.quests[quest];
        const i = s === null || s === undefined ? -1 : s === "done" ? q.steps.length : q.steps.findIndex((x) => x.id === s);
        furthest = Math.max(furthest, i);
    }
    const furthestId = furthest >= 0 ? q.steps[furthest].id : null;
    const later = new Set(q.steps.slice(furthest + 1).map((s) => s.id));
    const sources = new Set<string>();
    for (const r of Object.values(w.rooms)) for (const g of Object.values(r.content.items ?? {})) sources.add(g.item);
    for (const x of w.world.quests.values()) for (const it of x.rewards.items ?? []) sources.add(it.item);
    const scripts = allScripts(w);
    for (const s of scripts) for (const steps of Object.values(s.script.nodes)) for (const st of steps) for (const e of stepEffects(st)) {
        if ("give" in e) sources.add(e.give);
        if ("spawn" in e) sources.add(e.spawn);
    }
    const never = (c: Condition): string | null => {
        if (states.some((p) => holds(w, p, c))) return null;
        if ("has" in c && !sources.has(c.has)) return `nothing in the world gives ${c.has}`;
        if ("skill" in c && !trainable(w, c.skill)) return `${w.world.manifest?.skills[c.skill]?.name ?? c.skill} can't be trained yet (world.json: trainable false)`;
        return `${describeCondition(w, c)} never holds`;
    };
    const blocks: string[] = [];
    for (const s of scripts) {
        for (const [node, steps] of Object.entries(s.script.nodes)) {
            const moves = steps.some((st) => stepEffects(st).some((e) => ("stage" in e && e.stage === quest && later.has(e.to)) || ("complete" in e && e.complete === quest && furthest === q.steps.length - 1)));
            if (!moves) continue;
            const where = `${s.what}, node "${node}"`;
            if (visited.has(`${s.at}#${node}`)) {
                blocks.push(`${where} is reached but its effects never apply (a take of something not carried?)`);
                continue;
            }
            // the guards on the way into the node: the op's own gate (start node), the ifs and choices that lead there
            const guards: Condition[] = [];
            if (node === s.script.start && s.gate) guards.push(s.gate);
            for (const other of Object.values(s.script.nodes)) for (const st of other) {
                if ("if" in st && st.then === node) guards.push(st.if);
                if ("if" in st && st.else === node) guards.push({ not: st.if });
                if ("choose" in st) for (const c of st.choose) if (c.goto === node && c.if) guards.push(c.if);
            }
            const why = guards.flatMap((g) => {
                const dead = leaves(g).map(never).filter((x): x is string => x !== null);
                return dead.length ? [`it needs ${describeCondition(w, g)}, and ${[...new Set(dead)].join("; ")}`] : [];
            });
            blocks.push(`${where} is never reached${why.length ? `: ${why.join("; ")}` : ""}`);
        }
    }
    const at = furthestId === null ? "it is never started" : `it gets no further than step "${furthestId}"`;
    return { reason: `"${q.name}" can't be finished from a fresh player (${states.length} states searched): ${at}. ${blocks.length ? `What would move it on: ${blocks.join(". ")}.` : "Nothing in the world moves it on."}`, furthest: furthestId };
}

// ---------------------------------------------------------------- the search

/** Search for the shortest way a fresh player finishes `quest`. */
export function searchQuest(w: SimWorld, quest: Id, opts: SearchOptions = {}): SearchResult {
    const q = w.world.quests.get(quest);
    const rooms = Object.keys(w.rooms).sort();
    if (!q) return { quest, status: "impossible", reason: `no quest "${quest}"`, furthest: null, states: 0 };
    if (!rooms.length) return { quest, status: "impossible", reason: `"${q.name}": no room has content to play`, furthest: null, states: 0 };
    const maxStates = opts.maxStates ?? MAX_STATES;
    const maxChoices = opts.maxChoices ?? 8;
    const start = opts.start ?? { room: rooms[0], at: { x: 0, y: 0 } };
    const thresholds = skillThresholds(w);
    const fresh = freshPlayer(w, start.room, start.at);
    const visited = new Set<string>();
    const trace: SimOptions = { trace: (at, node) => void visited.add(`${at}#${node}`) };
    const states: TestPlayer[] = [fresh];
    const parent: Array<{ from: number; move: Move } | null> = [null];
    const index = new Map<string, number>([[stateKey(fresh), 0]]);
    const path = (i: number): PathStep[] => {
        const out: PathStep[] = [];
        for (let k = i; parent[k]; k = parent[k]!.from) out.unshift({ move: parent[k]!.move, text: moveText(w, parent[k]!.move) });
        return out;
    };
    if (fresh.quests[quest] === "done") return { quest, status: "complete", path: [], states: 1 };
    for (let head = 0; head < states.length; head++) {
        const p = states[head];
        for (const m of movesFor(w, p, rooms, thresholds)) {
            for (const o of outcomes(w, p, m, maxChoices, trace)) {
                const key = stateKey(o.p);
                if (index.has(key)) continue;
                index.set(key, states.length);
                states.push(o.p);
                parent.push({ from: head, move: o.move });
                if (o.p.quests[quest] === "done") return { quest, status: "complete", path: path(states.length - 1), states: states.length };
                if (states.length >= maxStates) return { quest, status: "unknown", reason: `"${q.name}": the search stopped at ${maxStates} states without finishing it (the bound of §9.2); this is not a pass`, states: states.length };
            }
        }
    }
    const { reason, furthest } = explain(w, quest, states, visited);
    return { quest, status: "impossible", reason, furthest, states: states.length };
}
