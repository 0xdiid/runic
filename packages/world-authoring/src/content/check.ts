// The content rules of world format 2 (docs/mvd/WORLD-EDITOR-BEHAVIOUR-SPEC.md §9.1): one pure module shared by
// `cache-build check` / `check-world`, and later the editor's live rules and the AI repair loop. No file system:
// the caller passes the loaded world (content/load.ts or parse.ts), each room's content and the facts of its
// geometry (`RoomFacts`, content/facts.ts builds them from a room file and the library).
//
// Every issue carries a stable rule id (the §9.1 table). When those rules find no error, B2's two dynamic rules
// run on the simulator (sim.ts): `quest-complete`, the completion search from a fresh player (search.ts), and
// `transcript`, the replay of every conformance transcript (transcript.ts). Room rules (`checkRoomContent`) look at one room; world rules (`checkWorldContent`)
// look at world/ and every room's content together (a quest step reached in one room and left in another).

import type { ContentIssue } from "./parse.ts";
import { CHATBOX_LINE_CHARS, wrapLines } from "@runic/kit/chatbox";
import { scriptOf, stepEffects } from "./script.ts";
import { searchQuest, type SearchResult } from "./search.ts";
import type { SimWorld } from "./sim.ts";
import { replayTranscript, type Transcript } from "./transcript.ts";
import type { Body, Choice, Condition, Conversation, Effect, IdsLock, ItemOn, Op, Quest, RoomContent, Script, Step, Tile, World } from "./types.ts";

export type { ContentIssue } from "./parse.ts";
export { scriptOf, stepEffects } from "./script.ts";

/** The stable rule ids of §9.1, and `transcript` (B2: a conformance transcript that no longer replays). */
export const CONTENT_RULES = [
    "content-schema", "ref", "placement-id", "menu", "spawn-tile", "zone", "goto", "unreachable-node", "dead-loop", "choices", "text", "skill",
    "quest-step", "step-reached", "step-left", "quest-complete", "lost-item", "take-ungated", "var-use", "budget", "ids-lock", "transcript",
] as const;
export type ContentRule = (typeof CONTENT_RULES)[number];

/** What the content rules need to know about a room's geometry and the library. */
export type RoomFacts = {
    slug: string;
    size: { w: number; h: number };
    /** the file's placements (not the shell) */
    placements: Array<{ index: number; id?: string; object: string; x: number; y: number; wall: boolean }>;
    /** local "x,y" tiles no one stands on: non-walkable footprints and blocked floors (water) */
    blocked: Set<string>;
    /** a library object's menu (its `actions`); undefined: no such object */
    actions(key: string): string[] | undefined;
};

/** A quest's completion search in short: the number of actions on the shortest path, or why there is none. */
export type Completion = { status: SearchResult["status"]; actions?: number; path?: string[]; states: number };

export type ContentReport = {
    errors: ContentIssue[];
    warnings: ContentIssue[];
    /** per quest (B2), when the search ran: only when the other rules found no error */
    completion?: Record<string, Completion>;
    /** conformance transcripts replayed (B2), when they ran */
    transcripts?: number;
};

/** The longest line, the chatbox width, and how many wrapped lines a `say` may take before it warns. */
export const MAX_TEXT = 200;
export const MAX_SAY_LINES = 4;
export const MAX_CHOICE_TEXT = 64;
export const MAX_MENU = 5;
/** quest step values: spaced by this on first allocation (spec §4.2) */
export const STAGE_STEP = 10;

/** A placement id (content.schema.json `Id`). */
export const ID_RE = /^[a-z][a-z0-9-]{1,47}$/;

const lines = (v: string | string[]): string[] => (Array.isArray(v) ? v : [v]);

// ---------------------------------------------------------------- the walk over every script

/** One script somewhere in the world, with where it lives and what it may reach. */
type ScriptSite = {
    at: string;
    script: Script;
    /** the room it belongs to (null: a world definition) */
    room: string | null;
    /** a conversation (say defaults to the speaker) or an object/trigger/item script */
    kind: "conversation" | "op";
    /** items known to be carried on entry (an item-on body: the item used) */
    entry: string[];
};

type Ctx = {
    world: World;
    /** the room content in scope (room scripts), for room-only conversations and zones */
    content: RoomContent | null;
    room: RoomFacts | null;
    /** a library object's menu; undefined: no such object (null lookup: the library is not known, skip) */
    actions: ((key: string) => string[] | undefined) | null;
    err(rule: ContentRule, message: string, at: string): void;
    warn(rule: ContentRule, message: string, at: string): void;
};

/** Every reference a condition makes (rules ref, skill, quest-step). */
function checkCondition(c: Condition, at: string, ctx: Ctx): void {
    const { world } = ctx;
    if ("all" in c) return c.all.forEach((x, i) => checkCondition(x, `${at}.all[${i}]`, ctx));
    if ("any" in c) return c.any.forEach((x, i) => checkCondition(x, `${at}.any[${i}]`, ctx));
    if ("not" in c) return checkCondition(c.not, `${at}.not`, ctx);
    if ("skill" in c) {
        if (world.manifest && !world.manifest.skills[c.skill]) ctx.err("skill", `skill "${c.skill}" is not in world.json skills`, at);
        if (!(c.level >= 1 && c.level <= 99)) ctx.err("skill", `level ${c.level} is outside 1..99`, at);
        return;
    }
    if ("has" in c) {
        if (!world.items.has(c.has)) ctx.err("ref", `no item "${c.has}" in world/items`, at);
        return;
    }
    if ("quest" in c) {
        const q = world.quests.get(c.quest);
        if (!q) return ctx.err("ref", `no quest "${c.quest}" in world/quests`, at);
        for (const k of ["at", "from", "before"] as const) {
            const step = c[k];
            if (step !== undefined && !q.steps.some((s) => s.id === step)) ctx.err("quest-step", `quest "${c.quest}" has no step "${step}" (${q.steps.map((s) => s.id).join(", ")})`, at);
        }
        return;
    }
    if ("flag" in c) return checkVar(c.flag, "flag", at, ctx);
    if ("var" in c) return checkVar(c.var, "count", at, ctx);
}

function checkVar(id: string, want: "flag" | "count", at: string, ctx: Ctx): void {
    const d = ctx.world.vars.get(id);
    if (!d) return ctx.err("ref", `no var "${id}" in world/vars.json`, at);
    if (d.kind !== want) ctx.err("ref", `"${id}" is a ${d.kind}; ${want === "flag" ? "read it with { var, min/max/eq }" : "read it with { flag, is }"}`, at);
}

function checkEffect(e: Effect, at: string, ctx: Ctx, site: ScriptSite): void {
    const { world } = ctx;
    if ("give" in e || "take" in e) {
        const id = "give" in e ? e.give : e.take;
        if (!world.items.has(id)) ctx.err("ref", `no item "${id}" in world/items`, at);
        return;
    }
    if ("set" in e || "add" in e) {
        const id = "set" in e ? e.set : e.add;
        const d = world.vars.get(id);
        if (!d) return ctx.err("ref", `no var "${id}" in world/vars.json`, at);
        if ("set" in e && d.kind === "flag" && typeof e.to !== "boolean") ctx.err("ref", `"${id}" is a flag: set it to true or false`, at);
        if ("set" in e && d.kind === "count" && typeof e.to !== "number") ctx.err("ref", `"${id}" is a count: set it to a number`, at);
        if ("add" in e && d.kind === "flag") ctx.err("ref", `"${id}" is a flag: add needs a count`, at);
        return;
    }
    if ("stage" in e) {
        const q = world.quests.get(e.stage);
        if (!q) return ctx.err("ref", `no quest "${e.stage}" in world/quests`, at);
        if (!q.steps.some((s) => s.id === e.to)) ctx.err("quest-step", `quest "${e.stage}" has no step "${e.to}" (${q.steps.map((s) => s.id).join(", ")})`, at);
        return;
    }
    if ("complete" in e) {
        if (!world.quests.has(e.complete)) ctx.err("ref", `no quest "${e.complete}" in world/quests`, at);
        return;
    }
    if ("xp" in e) {
        if (world.manifest && !world.manifest.skills[e.xp]) ctx.err("skill", `skill "${e.xp}" is not in world.json skills`, at);
        return;
    }
    if ("swap" in e) {
        if (!ctx.room) ctx.err("ref", `swap "${e.swap}": a world definition has no room, so it names no placement (swap from a room's content.json)`, at);
        else if (!ctx.room.placements.some((p) => p.id === e.swap)) ctx.err("ref", `no placement with id "${e.swap}" in rooms/${ctx.room.slug}/room.json`, at);
        if (e.to !== null && ctx.actions && !ctx.actions(e.to)) ctx.err("ref", `no object "${e.to}" in the library`, at);
        return;
    }
    if ("spawn" in e) {
        if (!world.items.has(e.spawn)) ctx.err("ref", `no item "${e.spawn}" in world/items`, at);
        if (ctx.room) spawnTile(ctx.room, e.at, 0, `item "${e.spawn}"`, at, ctx);
        return;
    }
    if ("call" in e) {
        if (world.manifest && !world.manifest.hooks.includes(e.call)) ctx.err("ref", `"${e.call}" is not a hook in world.json hooks (${world.manifest.hooks.join(", ") || "none"})`, at);
    }
    void site;
}

function checkText(text: string, at: string, ctx: Ctx): void {
    if (text.length > MAX_TEXT) ctx.err("text", `a line is ${text.length} characters; at most ${MAX_TEXT}`, at);
}

/** A conversation id resolves in the room's own dialogue (room scripts) or world/dialogue. */
function conversation(id: string, ctx: Ctx, roomScoped: boolean): Conversation | undefined {
    return (roomScoped ? ctx.content?.dialogue?.[id] : undefined) ?? ctx.world.dialogue.get(id);
}

function checkBodyRef(body: Body, at: string, ctx: Ctx, roomScoped: boolean): void {
    if (Array.isArray(body) || !("dialogue" in body)) return;
    const c = conversation(body.dialogue, ctx, roomScoped);
    if (!c) return ctx.err("ref", `no conversation "${body.dialogue}"${roomScoped ? " in this room's dialogue or" : " in"} world/dialogue`, at);
    if (body.node !== undefined && !c.nodes[body.node]) ctx.err("ref", `conversation "${body.dialogue}" has no node "${body.node}"`, at);
}

/** The node targets of a step (goto, then, else, choice gotos). */
function targets(s: Step): string[] {
    if ("goto" in s) return [s.goto];
    if ("if" in s) return [s.then, s.else].filter((t): t is string => t !== undefined);
    if ("choose" in s) return s.choose.map((c) => c.goto).filter((t): t is string => t !== undefined);
    return [];
}

/** Rules over one script: goto, unreachable-node, dead-loop, choices, text, budget, and every reference inside. */
function checkScript(site: ScriptSite, ctx: Ctx): void {
    const { script, at } = site;
    const nodes = Object.keys(script.nodes);
    const limits = ctx.world.manifest?.limits;
    if (limits && nodes.length > limits.nodesPerScript) ctx.err("budget", `${nodes.length} nodes; world.json allows ${limits.nodesPerScript} per script`, at);
    if (!script.nodes[script.start]) ctx.err("goto", `start "${script.start}" is not a node of this script (${nodes.join(", ")})`, `${at}.start`);
    const edges = new Map<string, Set<string>>();
    for (const [name, steps] of Object.entries(script.nodes)) {
        const out = new Set<string>();
        steps.forEach((s, i) => {
            const sat = `${at}.nodes.${name}[${i}]`;
            for (const t of targets(s)) {
                if (!script.nodes[t]) ctx.err("goto", `"${t}" is not a node of this script (${nodes.join(", ")})` + (nodes.length === 1 && nodes[0] === "start" ? `; a list of steps is the one node "start": make the body { "start", "nodes" } with a "${t}" node` : ""), sat);
                else out.add(t);
            }
            checkStep(s, sat, ctx, site);
        });
        edges.set(name, out);
    }
    // unreachable nodes: no path from start
    if (script.nodes[script.start]) {
        const seen = new Set([script.start]);
        const queue = [script.start];
        while (queue.length) for (const t of edges.get(queue.shift()!) ?? []) if (!seen.has(t)) (seen.add(t), queue.push(t));
        for (const n of nodes) if (!seen.has(n)) ctx.warn("unreachable-node", `node "${n}" can't be reached: nothing from "${script.start}" goes to it`, `${at}.nodes.${n}`);
    }
    // dead loops: a cycle of nodes none of which offers a choice (the player would be stuck)
    for (const scc of stronglyConnected(nodes, edges)) {
        const cyclic = scc.length > 1 || edges.get(scc[0])?.has(scc[0]);
        if (!cyclic) continue;
        if (scc.some((n) => script.nodes[n].some((s) => "choose" in s))) continue;
        ctx.err("dead-loop", `nodes ${scc.map((n) => `"${n}"`).join(", ")} loop with no choice on the way: the player would be stuck`, `${at}.nodes.${scc[0]}`);
    }
}

/** Tarjan's strongly connected components, in a stable order. */
function stronglyConnected(nodes: string[], edges: Map<string, Set<string>>): string[][] {
    let index = 0;
    const idx = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const on = new Set<string>();
    const out: string[][] = [];
    const visit = (v: string) => {
        idx.set(v, index);
        low.set(v, index++);
        stack.push(v);
        on.add(v);
        for (const w of edges.get(v) ?? []) {
            if (!idx.has(w)) {
                visit(w);
                low.set(v, Math.min(low.get(v)!, low.get(w)!));
            } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
        }
        if (low.get(v) === idx.get(v)) {
            const comp: string[] = [];
            let w: string;
            do {
                w = stack.pop()!;
                on.delete(w);
                comp.push(w);
            } while (w !== v);
            out.push(comp.sort((a, b) => nodes.indexOf(a) - nodes.indexOf(b)));
        }
    };
    for (const n of nodes) if (!idx.has(n)) visit(n);
    return out;
}

function checkStep(s: Step, at: string, ctx: Ctx, site: ScriptSite): void {
    if ("say" in s) {
        for (const l of lines(s.say)) {
            checkText(l, at, ctx);
            if (l.length <= MAX_TEXT && wrapLines(l).length > MAX_SAY_LINES) ctx.warn("text", `this line wraps to ${wrapLines(l).length} chatbox lines (${CHATBOX_LINE_CHARS} characters each); keep a say to ${MAX_SAY_LINES}`, at);
        }
        if (s.who !== undefined && s.who !== "npc" && s.who !== "player" && !ctx.world.npcs.has(s.who)) ctx.err("ref", `"${s.who}" is not "npc", "player" or a person in world/npcs`, at);
        return;
    }
    if ("message" in s) return lines(s.message).forEach((l) => checkText(l, at, ctx));
    if ("show" in s) {
        if (!ctx.world.items.has(s.show)) ctx.err("ref", `no item "${s.show}" in world/items`, at);
        return checkText(s.text, at, ctx);
    }
    if ("choose" in s) {
        if (s.choose.length < 2 || s.choose.length > 5) ctx.err("choices", `${s.choose.length} choice(s); a choice offers 2..5`, at);
        if (s.title !== undefined) checkText(s.title, at, ctx);
        s.choose.forEach((c: Choice, i) => {
            if (c.text.length > MAX_CHOICE_TEXT) ctx.err("choices", `choice text is ${c.text.length} characters; at most ${MAX_CHOICE_TEXT}`, `${at}.choose[${i}]`);
            if (c.if) checkCondition(c.if, `${at}.choose[${i}].if`, ctx);
        });
        return;
    }
    if ("produce" in s) {
        const recipe = s.produce;
        if (recipe.requires) checkCondition(recipe.requires, `${at}.produce.requires`, ctx);
        if (((recipe.interval ?? 0) > 0 || recipe.resource) && site.kind === "conversation") ctx.err("ref", "timed production and shared resources are for object scripts", at);
        return stepEffects(s).forEach((effect, i) => checkEffect(effect, `${at}.produce.effects[${i}]`, ctx, site));
    }
    if ("do" in s) return s.do.forEach((e, i) => checkEffect(e, `${at}.do[${i}]`, ctx, site));
    if ("if" in s) return checkCondition(s.if, `${at}.if`, ctx);
    if ("play" in s) {
        if (!conversation(s.play, ctx, site.room !== null)) ctx.err("ref", `no conversation "${s.play}"`, at);
        return;
    }
    if ("wait" in s && site.kind === "conversation") ctx.err("ref", "wait is for object scripts; a conversation does not wait", at);
}

/** A person or ground item tile: inside the room, free and walkable; a wander radius that stays inside. */
function spawnTile(room: RoomFacts, t: Tile, wander: number, what: string, at: string, ctx: Ctx): void {
    const { w, h } = room.size;
    if (t.x < 0 || t.y < 0 || t.x >= w || t.y >= h) return ctx.err("spawn-tile", `${what} at ${t.x},${t.y} is outside the ${w} x ${h} room`, at);
    if (room.blocked.has(`${t.x},${t.y}`)) ctx.err("spawn-tile", `${what} at ${t.x},${t.y} is on a tile no one can stand on`, at);
    if (wander && (t.x - wander < 0 || t.y - wander < 0 || t.x + wander >= w || t.y + wander >= h)) ctx.err("spawn-tile", `${what} wanders ${wander} tiles from ${t.x},${t.y}, out of the ${w} x ${h} room`, at);
}

function checkOp(op: Op | ItemOn, at: string, ctx: Ctx, roomScoped: boolean, sites: ScriptSite[]): void {
    if ("label" in op) checkText(op.label, `${at}.label`, ctx);
    else if (!ctx.world.items.has(op.item)) ctx.err("ref", `no item "${op.item}" in world/items`, `${at}.item`);
    if (op.otherwise !== undefined) checkText(op.otherwise, `${at}.otherwise`, ctx);
    if (op.if) checkCondition(op.if, `${at}.if`, ctx);
    checkBodyRef(op.run, `${at}.run`, ctx, roomScoped);
    const script = scriptOf(op.run);
    const entry = [...("item" in op ? [op.item] : []), ...(op.if ? known(op.if, true) : [])];
    if (script) sites.push({ at: `${at}.run`, script, room: roomScoped ? (ctx.room?.slug ?? null) : null, kind: "op", entry });
}

// ---------------------------------------------------------------- what a condition tells about carried items

/** Items a condition proves carried when it evaluates to `value` (for take-ungated). */
export function known(c: Condition, value: boolean): string[] {
    if ("has" in c) return value ? [c.has] : [];
    if ("not" in c) return known(c.not, !value);
    if ("all" in c) return value ? c.all.flatMap((x) => known(x, true)) : [];
    if ("any" in c) return value ? [] : c.any.flatMap((x) => known(x, false));
    return [];
}

/** take-ungated: a forward walk of each script; a `take` must follow a `has` (or a give, or the item used) on every path. */
function takeGating(site: ScriptSite, ctx: Ctx): void {
    const { script, at } = site;
    if (!script.nodes[script.start]) return;
    const entry = new Map<string, Set<string>>();
    const queue: string[] = [];
    const flow = (node: string, k: Set<string>) => {
        const cur = entry.get(node);
        if (!cur) entry.set(node, new Set(k));
        else {
            const meet = new Set([...cur].filter((x) => k.has(x)));
            if (meet.size === cur.size) return;
            entry.set(node, meet);
        }
        queue.push(node);
    };
    const walk = (node: string, report: boolean) => {
        const k = new Set(entry.get(node));
        const steps = script.nodes[node] ?? [];
        for (let i = 0; i < steps.length; i++) {
            const s = steps[i];
            const go = (t: string | undefined, extra: string[]) => t !== undefined && script.nodes[t] && !report && flow(t, new Set([...k, ...extra]));
            if ("if" in s) {
                go(s.then, known(s.if, true));
                go(s.else, known(s.if, false));
                if (s.then !== undefined && s.else !== undefined) return;
                const fall = s.then !== undefined ? known(s.if, false) : s.else !== undefined ? known(s.if, true) : [];
                for (const x of fall) k.add(x);
                continue;
            }
            if ("goto" in s) return void go(s.goto, []);
            if ("choose" in s) return void s.choose.forEach((c) => go(c.goto, c.if ? known(c.if, true) : []));
            if ("play" in s) return;
            if ("do" in s || "produce" in s) {
                if ("produce" in s) for (const item of s.produce.exchange.take ?? []) k.add(item.item);
                stepEffects(s).forEach((e, j) => {
                    if ("give" in e) k.add(e.give);
                    if ("take" in e) {
                        if (report && !k.has(e.take) && !("produce" in s && j < (s.produce.exchange.take?.length ?? 0))) ctx.warn("take-ungated", `takes "${e.take}" with no "has" check before it on this path: the whole step fails at runtime if it is not carried`, `${at}.nodes.${node}[${i}].do[${j}]`);
                        k.delete(e.take);
                    }
                });
            }
        }
    };
    flow(script.start, new Set(site.entry));
    for (let guard = 0; queue.length && guard < 10_000; guard++) walk(queue.shift()!, false);
    for (const node of entry.keys()) walk(node, true);
}

// ---------------------------------------------------------------- room rules

/** Every script of a room's content, and the room rules (ref, placement-id, menu, spawn-tile, zone, budget, …). */
function roomSites(content: RoomContent, room: RoomFacts, ctx: Ctx, label: string): ScriptSite[] {
    const sites: ScriptSite[] = [];
    const { world } = ctx;
    const limits = world.manifest?.limits;
    // placement ids: unique; every objects key names one
    const byId = new Map<string, RoomFacts["placements"][number]>();
    for (const p of room.placements) {
        if (p.id === undefined) continue;
        if (!ID_RE.test(p.id)) ctx.err("placement-id", `placement id "${p.id}" must match ${ID_RE.source}`, `rooms/${room.slug}/room.json $.placements[${p.index}]`);
        const prev = byId.get(p.id);
        if (prev) ctx.err("placement-id", `placement id "${p.id}" is used twice (placements ${prev.index} and ${p.index})`, `rooms/${room.slug}/room.json $.placements[${p.index}]`);
        else byId.set(p.id, p);
    }
    for (const [id, b] of Object.entries(content.objects ?? {})) {
        const at = `${label} $.objects.${id}`;
        if (b.name !== undefined) checkText(b.name, `${at}.name`, ctx);
        const p = byId.get(id);
        // a missing placement is reported once; its behaviour is still checked (no menu to hold it to)
        if (!p) ctx.err("placement-id", `no placement with id "${id}" in rooms/${room.slug}/room.json`, at);
        const menu = b.menu ?? (p ? (room.actions(p.object) ?? []) : undefined);
        if (b.menu) {
            if (b.menu.length > MAX_MENU) ctx.err("menu", `a menu holds at most ${MAX_MENU} actions (${b.menu.length})`, `${at}.menu`);
            if (p?.wall) ctx.warn("menu", `a menu of its own on a wall piece (${p.object}) allocates a variant wall definition`, `${at}.menu`);
            b.menu.forEach((m, i) => checkText(m, `${at}.menu[${i}]`, ctx));
        }
        if (limits && (b.ops?.length ?? 0) > limits.opsPerObject) ctx.err("budget", `${b.ops!.length} actions; world.json allows ${limits.opsPerObject} per object`, `${at}.ops`);
        (b.ops ?? []).forEach((op, i) => {
            if (menu && !menu.includes(op.label)) ctx.err("menu", `"${op.label}" is not on ${p?.object ?? "this placement"}'s menu (${menu.map((m) => `"${m}"`).join(", ") || "none"}); add a menu to this placement or use one of those`, `${at}.ops[${i}]`);
            checkOp(op, `${at}.ops[${i}]`, ctx, true, sites);
        });
        (b.itemOn ?? []).forEach((op, i) => checkOp(op, `${at}.itemOn[${i}]`, ctx, true, sites));
        if (b.examine !== undefined) checkText(b.examine, `${at}.examine`, ctx);
    }
    const npcs = Object.entries(content.npcs ?? {});
    if (limits && npcs.length > limits.npcsPerRoom) ctx.err("budget", `${npcs.length} people; world.json allows ${limits.npcsPerRoom} per room`, `${label} $.npcs`);
    for (const [id, s] of npcs) {
        const at = `${label} $.npcs.${id}`;
        const def = world.npcs.get(s.npc);
        if (!def) ctx.err("ref", `no person "${s.npc}" in world/npcs`, at);
        spawnTile(room, s, s.wander ?? 0, `person "${id}"`, at, ctx);
        if (def?.size === 2) for (const t of [{ x: s.x + 1, y: s.y }, { x: s.x, y: s.y + 1 }, { x: s.x + 1, y: s.y + 1 }]) spawnTile(room, t, 0, `person "${id}" (2 x 2)`, at, ctx);
        if (s.if) checkCondition(s.if, `${at}.if`, ctx);
        if (s.talk !== undefined && !conversation(s.talk, ctx, true)) ctx.err("ref", `no conversation "${s.talk}" in this room's dialogue or world/dialogue`, `${at}.talk`);
    }
    for (const [id, g] of Object.entries(content.items ?? {})) {
        const at = `${label} $.items.${id}`;
        if (!world.items.has(g.item)) ctx.err("ref", `no item "${g.item}" in world/items`, at);
        spawnTile(room, g, 0, `ground item "${id}"`, at, ctx);
        if (g.if) checkCondition(g.if, `${at}.if`, ctx);
    }
    for (const [id, z] of Object.entries(content.zones ?? {})) {
        const at = `${label} $.zones.${id}`;
        if (z.x0 > z.x1 || z.y0 > z.y1) ctx.err("zone", `zone "${id}" is empty (x0 ${z.x0} > x1 ${z.x1} or y0 ${z.y0} > y1 ${z.y1})`, at);
        if (z.x0 < 0 || z.y0 < 0 || z.x1 >= room.size.w || z.y1 >= room.size.h) ctx.err("zone", `zone "${id}" (${z.x0},${z.y0})..(${z.x1},${z.y1}) runs out of the ${room.size.w} x ${room.size.h} room`, at);
    }
    for (const [id, t] of Object.entries(content.triggers ?? {})) {
        const at = `${label} $.triggers.${id}`;
        if (t.on !== "arrive" && t.zone === undefined) ctx.err("zone", `a trigger on "${t.on}" needs a zone`, at);
        if (t.on === "arrive" && t.zone !== undefined) ctx.warn("zone", `a trigger on "arrive" fires on entering the room; its zone "${t.zone}" is not read`, at);
        if (t.zone !== undefined && !content.zones?.[t.zone]) ctx.err("ref", `no zone "${t.zone}" in this room's zones`, `${at}.zone`);
        if (t.if) checkCondition(t.if, `${at}.if`, ctx);
        if (t.once !== undefined) checkVar(t.once, "flag", `${at}.once`, ctx);
        checkBodyRef(t.run, `${at}.run`, ctx, true);
        const script = scriptOf(t.run);
        if (script) sites.push({ at: `${at}.run`, script, room: room.slug, kind: "op", entry: t.if ? known(t.if, true) : [] });
    }
    for (const [id, c] of Object.entries(content.dialogue ?? {})) {
        const at = `${label} $.dialogue.${id}`;
        if (c.speaker !== undefined && !world.npcs.has(c.speaker)) ctx.err("ref", `no person "${c.speaker}" in world/npcs`, `${at}.speaker`);
        sites.push({ at, script: c, room: room.slug, kind: "conversation", entry: [] });
    }
    return sites;
}

// ---------------------------------------------------------------- world rules

/** Every script defined in world/ (people's and items' ops, shared conversations) and their references. */
function worldSites(ctx: Ctx): ScriptSite[] {
    const sites: ScriptSite[] = [];
    const { world } = ctx;
    for (const [id, d] of world.dialogue) {
        const at = `world/dialogue/${id}.json $`;
        if (d.speaker !== undefined && !world.npcs.has(d.speaker)) ctx.err("ref", `no person "${d.speaker}" in world/npcs`, `${at}.speaker`);
        sites.push({ at, script: d, room: null, kind: "conversation", entry: [] });
    }
    for (const [id, n] of world.npcs) {
        const at = `world/npcs/${id}.json $`;
        checkText(n.name, `${at}.name`, ctx);
        checkText(n.examine, `${at}.examine`, ctx);
        if (n.talk !== undefined && !world.dialogue.has(n.talk)) ctx.err("ref", `no conversation "${n.talk}" in world/dialogue`, `${at}.talk`);
        (n.ops ?? []).forEach((op, i) => checkOp(op, `${at}.ops[${i}]`, ctx, false, sites));
        (n.itemOn ?? []).forEach((op, i) => checkOp(op, `${at}.itemOn[${i}]`, ctx, false, sites));
    }
    for (const [id, it] of world.items) {
        const at = `world/items/${id}.json $`;
        checkText(it.name, `${at}.name`, ctx);
        checkText(it.examine, `${at}.examine`, ctx);
        if (ctx.actions && !ctx.actions(it.model)) ctx.err("ref", `model "${it.model}" is not an object in the library (make it with Describe it, or name an existing one)`, `${at}.model`);
        (it.ops ?? []).forEach((op, i) => checkOp(op, `${at}.ops[${i}]`, ctx, false, sites));
        (it.on ?? []).forEach((op, i) => checkOp(op, `${at}.on[${i}]`, ctx, false, sites));
    }
    for (const [id, q] of world.quests) {
        const at = `world/quests/${id}.json $`;
        for (const t of [q.name, q.startHint, ...q.steps.flatMap((s) => s.journal), ...q.done.journal, ...(q.rewards.text ?? [])]) checkText(t, at, ctx);
        (q.requires ?? []).forEach((c, i) => checkCondition(c, `${at}.requires[${i}]`, ctx));
        const seen = new Set<string>();
        q.steps.forEach((s, i) => {
            if (seen.has(s.id)) ctx.err("quest-step", `step "${s.id}" is listed twice`, `${at}.steps[${i}]`);
            seen.add(s.id);
        });
        (q.rewards.xp ?? []).forEach((x, i) => {
            if (world.manifest && !world.manifest.skills[x.skill]) ctx.err("skill", `skill "${x.skill}" is not in world.json skills`, `${at}.rewards.xp[${i}]`);
        });
        (q.rewards.items ?? []).forEach((x, i) => {
            if (!world.items.has(x.item)) ctx.err("ref", `no item "${x.item}" in world/items`, `${at}.rewards.items[${i}]`);
        });
    }
    return sites;
}

/** Facts gathered over every script and spawn in the world (step-reached, step-left, var-use, lost-item). */
type Usage = {
    stagesTo: Map<string, Set<string>>;
    completes: Set<string>;
    varReads: Map<string, string>;
    varWrites: Map<string, string>;
    gives: Map<string, string[]>;
    takes: Map<string, string[]>;
};

function conditionUse(c: Condition, at: string, u: Usage): void {
    if ("all" in c) return c.all.forEach((x) => conditionUse(x, at, u));
    if ("any" in c) return c.any.forEach((x) => conditionUse(x, at, u));
    if ("not" in c) return conditionUse(c.not, at, u);
    if ("flag" in c && !u.varReads.has(c.flag)) u.varReads.set(c.flag, at);
    if ("var" in c && !u.varReads.has(c.var)) u.varReads.set(c.var, at);
}

function scriptUse(site: ScriptSite, u: Usage): void {
    for (const [name, steps] of Object.entries(site.script.nodes)) {
        steps.forEach((s, i) => {
            const at = `${site.at}.nodes.${name}[${i}]`;
            if ("if" in s) conditionUse(s.if, at, u);
            if ("choose" in s) for (const c of s.choose) if (c.if) conditionUse(c.if, at, u);
            if ("produce" in s && s.produce.requires) conditionUse(s.produce.requires, at, u);
            if ("do" in s || "produce" in s) {
                for (const e of stepEffects(s)) {
                    if ("stage" in e) (u.stagesTo.get(e.stage) ?? u.stagesTo.set(e.stage, new Set()).get(e.stage)!).add(e.to);
                    if ("complete" in e) u.completes.add(e.complete);
                    if ("set" in e && !u.varWrites.has(e.set)) u.varWrites.set(e.set, at);
                    if ("add" in e) {
                        if (!u.varWrites.has(e.add)) u.varWrites.set(e.add, at);
                        if (!u.varReads.has(e.add)) u.varReads.set(e.add, at);
                    }
                    if ("give" in e) (u.gives.get(e.give) ?? u.gives.set(e.give, []).get(e.give)!).push(at);
                    if ("spawn" in e) (u.gives.get(e.spawn) ?? u.gives.set(e.spawn, []).get(e.spawn)!).push(at);
                    if ("take" in e) (u.takes.get(e.take) ?? u.takes.set(e.take, []).get(e.take)!).push(at);
                }
            }
        });
    }
}

// ---------------------------------------------------------------- the ids lock

/**
 * Quest stage values for the lock (spec §4.2): kept once allocated; a new step takes the midpoint of its
 * allocated neighbours, or the last value + 10; `done` is allocated after the steps. Issues (rule quest-step)
 * when no gap is left or allocated values no longer rise in the authored order.
 */
export function allocateStages(world: World, lock: IdsLock): { lock: IdsLock; changed: boolean; issues: ContentIssue[] } {
    const issues: ContentIssue[] = [];
    const quests: NonNullable<IdsLock["quests"]> = {};
    let changed = false;
    for (const [id, entry] of Object.entries(lock.quests ?? {})) quests[id] = { ...entry, stages: { ...entry.stages } };
    for (const [id, q] of [...world.quests].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const at = `world/quests/${id}.json $.steps`;
        const entry = quests[id] ?? { stages: {}, done: 0 };
        const values = q.steps.map((s) => entry.stages[s.id]);
        for (let i = 0; i < q.steps.length; i++) {
            if (values[i] !== undefined) continue;
            const prev = Math.max(0, ...values.slice(0, i).filter((v): v is number => v !== undefined));
            const next = values.slice(i + 1).find((v) => v !== undefined) ?? (entry.done || undefined);
            let v: number;
            if (next === undefined) v = prev + STAGE_STEP;
            else if (next - prev >= 2) v = Math.floor((prev + next) / 2);
            else {
                issues.push({ rule: "quest-step", message: `no stage value is left between ${prev} and ${next} for the new step "${q.steps[i].id}" (step values never change once allocated)`, at: `${at}[${i}]` });
                continue;
            }
            values[i] = v;
            entry.stages[q.steps[i].id] = v;
            changed = true;
        }
        const allocated = values.filter((v): v is number => v !== undefined);
        for (let i = 1; i < allocated.length; i++) {
            if (allocated[i] <= allocated[i - 1]) {
                issues.push({ rule: "quest-step", message: `the steps were reordered after their values were allocated (${q.steps.map((s) => `${s.id}=${entry.stages[s.id]}`).join(", ")}); steps keep their order once allocated`, at });
                break;
            }
        }
        if (!entry.done) {
            entry.done = Math.max(0, ...allocated) + STAGE_STEP;
            changed = true;
        } else if (allocated.some((v) => v >= entry.done)) issues.push({ rule: "quest-step", message: `a step's value is at or above the completion value ${entry.done}`, at });
        quests[id] = entry;
    }
    const next: IdsLock = { ...lock, schema: 1 };
    if (Object.keys(quests).length) next.quests = quests;
    return { lock: next, changed, issues };
}

/** ids-lock: every id the base lock holds keeps its value; no value is shared within a section. */
export function lockIssues(base: IdsLock | null, lock: IdsLock, label = "world/ids.lock.json"): ContentIssue[] {
    const out: ContentIssue[] = [];
    const flat = (l: IdsLock): Map<string, number> => {
        const m = new Map<string, number>();
        for (const sec of ["npcs", "items", "vars", "locVariants"] as const) for (const [k, v] of Object.entries(l[sec] ?? {})) m.set(`${sec}.${k}`, v);
        for (const [q, e] of Object.entries(l.quests ?? {})) {
            if (e.varp !== undefined) m.set(`quests.${q}.varp`, e.varp);
            for (const [s, v] of Object.entries(e.stages)) m.set(`quests.${q}.stages.${s}`, v);
            m.set(`quests.${q}.done`, e.done);
        }
        return m;
    };
    const now = flat(lock);
    if (base) {
        for (const [k, v] of flat(base)) {
            if (!now.has(k)) out.push({ rule: "ids-lock", message: `${k} (${v}) is in main's lock and was removed; ids are never removed (a retired id stays)`, at: `${label} $.${k}` });
            else if (now.get(k) !== v) out.push({ rule: "ids-lock", message: `${k} was ${v} on main and is ${now.get(k)} here; ids never change`, at: `${label} $.${k}` });
        }
    }
    const sections = new Map<string, Map<number, string>>();
    for (const [k, v] of now) {
        const sec = k.startsWith("quests.") ? (k.endsWith(".varp") ? "quests.varp" : k.split(".").slice(0, 2).join(".")) : k.split(".")[0];
        const seen = sections.get(sec) ?? sections.set(sec, new Map()).get(sec)!;
        if (seen.has(v)) out.push({ rule: "ids-lock", message: `${k} and ${seen.get(v)} share the value ${v}`, at: `${label} $.${k}` });
        else seen.set(v, k);
    }
    return out;
}

// ---------------------------------------------------------------- entry points

export type RoomInput = { content: RoomContent; facts: RoomFacts };

export type WorldCheckInput = {
    world: World;
    /** every room with a content.json, or with placement ids (all of them: a quest can span rooms) */
    rooms: RoomInput[];
    /** the library's menus (object keys for item models and swaps); omitted: not checked */
    actions?: (key: string) => string[] | undefined;
    /** main's ids lock for `ids-lock` (null: none on main yet; undefined: not compared) */
    lockBase?: IdsLock | null;
    /** issues from loading (content-schema); when there are any, the other rules do not run */
    loadIssues?: ContentIssue[];
    /** report room rules for these rooms only (`check <slug>`); the others still count for usage. Default: all */
    only?: string[];
    /** conformance transcripts to replay (world/tests), loaded */
    transcripts?: Array<{ label: string; transcript: Transcript }>;
    /** run the B2 rules (completion search, transcripts) when the others pass; default true */
    simulate?: boolean;
};

function reporter(): { r: ContentReport; ctx: (world: World, content: RoomContent | null, room: RoomFacts | null, actions: Ctx["actions"], quiet?: boolean) => Ctx } {
    const r: ContentReport = { errors: [], warnings: [] };
    const seen = new Set<string>();
    const push = (list: ContentIssue[], rule: string, message: string, at: string) => {
        const key = `${rule}\u0000${message}\u0000${at}`;
        if (seen.has(key)) return;
        seen.add(key);
        list.push({ rule, message, at });
    };
    const none = () => undefined;
    return {
        r,
        ctx: (world, content, room, actions, quiet) => ({
            world,
            content,
            room,
            actions,
            err: quiet ? none : (rule, m, at) => push(r.errors, rule, m, at),
            warn: quiet ? none : (rule, m, at) => push(r.warnings, rule, m, at),
        }),
    };
}

/**
 * The content rules (§9.1, without the B2 completion search) over world/ and every room's content: room rules
 * for each room (ref, placement-id, menu, spawn-tile, zone, goto, …), then the rules that need them all
 * (step-reached, step-left, var-use, lost-item, ids-lock). Load issues stop it, like a room's schema errors.
 */
export function checkWorldContent(input: WorldCheckInput): ContentReport {
    const { r, ctx } = reporter();
    if (input.loadIssues?.length) {
        r.errors.push(...input.loadIssues);
        return r;
    }
    const { world } = input;
    const actions = input.actions ?? null;
    const c = ctx(world, null, null, actions);
    if (!world.manifest && (input.rooms.some((x) => Object.keys(x.content).length > 2) || world.quests.size || world.items.size)) {
        c.err("content-schema", "behaviour needs world/world.json (world format 2: the skill set, hooks and limits)", "world/world.json");
        return r;
    }
    const sites = worldSites(c);
    for (const site of sites) {
        checkScript(site, c);
        takeGating(site, c);
    }
    const all: ScriptSite[] = [...sites];
    for (const room of input.rooms) {
        const quiet = input.only !== undefined && !input.only.includes(room.facts.slug);
        const rc = ctx(world, room.content, room.facts, room.facts.actions, quiet);
        const rs = roomSites(room.content, room.facts, rc, `rooms/${room.facts.slug}/content.json`);
        for (const site of rs) {
            checkScript(site, rc);
            takeGating(site, rc);
        }
        all.push(...rs);
    }
    const u: Usage = { stagesTo: new Map(), completes: new Set(), varReads: new Map(), varWrites: new Map(), gives: new Map(), takes: new Map() };
    for (const s of all) scriptUse(s, u);
    for (const room of input.rooms) {
        const label = `rooms/${room.facts.slug}/content.json $`;
        for (const [id, o] of Object.entries(room.content.objects ?? {})) for (const op of [...(o.ops ?? []), ...(o.itemOn ?? [])]) if (op.if) conditionUse(op.if, `${label}.objects.${id}`, u);
        for (const [id, n] of Object.entries(room.content.npcs ?? {})) if (n.if) conditionUse(n.if, `${label}.npcs.${id}`, u);
        for (const [id, g] of Object.entries(room.content.items ?? {})) {
            if (g.if) conditionUse(g.if, `${label}.items.${id}`, u);
            (u.gives.get(g.item) ?? u.gives.set(g.item, []).get(g.item)!).push(`${label}.items.${id}`);
        }
        for (const [id, t] of Object.entries(room.content.triggers ?? {})) {
            if (t.if) conditionUse(t.if, `${label}.triggers.${id}`, u);
            if (t.once !== undefined) {
                if (!u.varReads.has(t.once)) u.varReads.set(t.once, `${label}.triggers.${id}.once`);
                if (!u.varWrites.has(t.once)) u.varWrites.set(t.once, `${label}.triggers.${id}.once`);
            }
        }
    }
    for (const [, n] of world.npcs) for (const op of [...(n.ops ?? []), ...(n.itemOn ?? [])]) if (op.if) conditionUse(op.if, `world/npcs/${n.id}.json`, u);
    for (const [, it] of world.items) for (const op of [...(it.ops ?? []), ...(it.on ?? [])]) if (op.if) conditionUse(op.if, `world/items/${it.id}.json`, u);
    for (const [, q] of world.quests) {
        for (const x of q.requires ?? []) conditionUse(x, `world/quests/${q.id}.json`, u);
        for (const x of q.rewards.items ?? []) (u.gives.get(x.item) ?? u.gives.set(x.item, []).get(x.item)!).push(`world/quests/${q.id}.json $.rewards`);
    }
    // step-reached / step-left
    for (const [id, q] of world.quests) {
        const to = u.stagesTo.get(id) ?? new Set<string>();
        q.steps.forEach((s, i) => {
            const at = `world/quests/${id}.json $.steps[${i}]`;
            if (!to.has(s.id)) c.err("step-reached", `nothing in the world moves "${q.name}" to step "${s.id}" (no { stage: "${id}", to: "${s.id}" } effect)`, at);
            const last = i === q.steps.length - 1;
            if (!last && !q.steps.slice(i + 1).some((t) => to.has(t.id))) c.warn("step-left", `nothing moves "${q.name}" on from step "${s.id}" to a later step`, at);
            if (last && !u.completes.has(id)) c.warn("step-left", `nothing completes "${q.name}" (no { complete: "${id}" } effect) after its last step "${s.id}"`, at);
        });
    }
    // var-use
    for (const [id] of world.vars) {
        const at = `world/vars.json $.vars.${id}`;
        const read = u.varReads.has(id), written = u.varWrites.has(id);
        if (!read && !written) c.warn("var-use", `"${id}" is declared but never read or written`, at);
        else if (!written) c.warn("var-use", `"${id}" is read (${u.varReads.get(id)}) but nothing writes it`, at);
        else if (!read) c.warn("var-use", `"${id}" is written (${u.varWrites.get(id)}) but nothing reads it`, at);
    }
    // lost-item (static, B1): a hand-in of a droppable item with one source; an item taken in several places with one source
    for (const [item, takes] of u.takes) {
        const def = world.items.get(item);
        if (!def) continue;
        const sources = u.gives.get(item) ?? [];
        if (def.droppable !== false && sources.length <= 1) c.warn("lost-item", `"${item}" is handed in (${takes[0]}) but can be dropped, and has ${sources.length ? "one source" : "no source"}: a player who drops it is stuck (make it droppable: false, or add a second source)`, `world/items/${item}.json $`);
        else if (takes.length > 1 && sources.length <= 1) c.warn("lost-item", `"${item}" is taken in ${takes.length} places (${takes.join("; ")}) but given in ${sources.length}: one use can consume what another needs`, `world/items/${item}.json $`);
    }
    if (input.lockBase !== undefined) for (const i of lockIssues(input.lockBase, world.lock)) c.err("ids-lock", i.message, i.at ?? "world/ids.lock.json");
    const alloc = allocateStages(world, world.lock);
    for (const i of alloc.issues) c.err("quest-step", i.message, i.at ?? "");
    // B2: the simulator's rules, on a world the static rules accept
    if (input.simulate !== false && !r.errors.length) simulate(input, c, r);
    return r;
}

/** The world as the simulator plays it: world/ and every room with content. */
export function simWorldOf(world: World, rooms: RoomInput[]): SimWorld {
    const out: SimWorld = { world, rooms: {} };
    for (const r of rooms) {
        const placements: Record<string, string> = {};
        for (const p of r.facts.placements) if (p.id !== undefined) placements[p.id] = p.object;
        out.rooms[r.facts.slug] = { content: r.content, placements };
    }
    return out;
}

/** quest-complete (§9.2) for every quest, and the replay of every transcript (§8.4). */
function simulate(input: WorldCheckInput, c: Ctx, r: ContentReport): void {
    const w = simWorldOf(input.world, input.rooms);
    if (!Object.keys(w.rooms).length) return;
    r.completion = {};
    for (const id of [...input.world.quests.keys()].sort()) {
        const res = searchQuest(w, id);
        const at = `world/quests/${id}.json $`;
        if (res.status === "complete") r.completion[id] = { status: res.status, actions: res.path.length, path: res.path.map((p) => p.text), states: res.states };
        else {
            r.completion[id] = { status: res.status, states: res.states };
            if (res.status === "impossible") c.err("quest-complete", res.reason, at);
            else c.warn("quest-complete", res.reason, at);
        }
    }
    r.transcripts = 0;
    for (const { label, transcript } of input.transcripts ?? []) {
        const res = replayTranscript(w, transcript);
        r.transcripts++;
        if (!res.ok) c.err("transcript", `the transcript no longer replays: ${res.mismatch!.message} (re-record it with \`cache-build record-transcript ${label}\` if the change is meant)`, `${label} $.steps[${res.mismatch!.step}]`);
    }
}

/** Every Quest reachable through the world (for callers that list them, e.g. check-world info). */
export const questList = (world: World): Quest[] => [...world.quests.values()];

/** The B2 line of a check: each quest's shortest path (or its failure) and the transcripts replayed. */
export function describeSimulation(i: { completion?: Record<string, Completion>; transcripts?: number }): string | null {
    if (!i.completion) return null;
    const quests = Object.entries(i.completion).map(([id, c]) => (c.status === "complete" ? `${id} can be finished in ${c.actions} actions (${c.path!.join(" → ")}; ${c.states} states)` : `${id}: ${c.status} (${c.states} states)`));
    return `simulation: ${quests.join("; ") || "no quests"}; ${i.transcripts ?? 0} transcript(s) replayed`;
}
