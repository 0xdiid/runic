// The behaviour simulator, the completion search and the conformance transcripts (behaviour spec §8.2, §8.4,
// §9.2; B2 acceptance in §11): the §8.4 transcript replays exactly, the search finds the hamlet quest's 5-action
// path, a chest with no way to open it fails `quest-complete` naming the chest, and 1,000 random
// walks never see a partial `do`.

import { ROOMS, WORLD } from "./fixtures.ts";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { canonicalJson } from "../src/content/load.ts";
import { checkSlugWithContent, loadSimWorld } from "../src/content/run.ts";
import { searchQuest, stateKey } from "../src/content/search.ts";
import { clonePlayer, enterRoom, freshPlayer, onMove, startItemOn, startOp, type Event, type Session, type SimWorld, type TestPlayer } from "../src/content/sim.ts";
import { recordInputs, recordTranscript, replayTranscript, type Transcript } from "../src/content/transcript.ts";
import type { Conversation, Effect, IdsLock } from "../src/content/types.ts";
import { Library, REPO_ROOT } from "../src/room.ts";

// parsed JSON reached into freely
type Json = any;

const lib = new Library();
const TRANSCRIPT_FILE = path.join(WORLD, "tests/quiet-spring.transcript.json");
const loadHamlet = (): SimWorld => {
    const { w, issues } = loadSimWorld({ roomsDir: ROOMS, lib });
    assert.deepEqual(issues, []);
    return w;
};
const W = loadHamlet();
/** a copy of the world whose objects can be changed (the maps and the content are deep-copied) */
function copyWorld(w: SimWorld): SimWorld {
    const j = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    const world = { ...w.world, manifest: j(w.world.manifest), lock: j(w.world.lock), items: new Map(j([...w.world.items])), npcs: new Map(j([...w.world.npcs])), quests: new Map(j([...w.world.quests])), dialogue: new Map(j([...w.world.dialogue])), vars: new Map(j([...w.world.vars])) };
    return { world, rooms: j(w.rooms) };
}
const maud = (w: SimWorld): Conversation => w.world.dialogue.get("maud")!;

/** Play a session to its end, answering prompts with `pick`; the events. */
function play(s: Session, pick: (options: number[]) => number = (o) => o[0]): Event[] {
    const out: Event[] = [];
    for (let i = 0; i < 1000; i++) {
        const e = s.next();
        out.push(e);
        if (e.kind === "end") return out;
        if (e.kind === "choose") s.choose(pick(e.options.map((o) => o.index)));
    }
    throw new Error("the session did not end");
}

// ---------------------------------------------------------------- acceptance 1: the §8.4 transcript

test("acceptance: the §8.4 transcript of The Quiet Spring replays exactly", () => {
    const t = JSON.parse(readFileSync(TRANSCRIPT_FILE, "utf8")) as Transcript;
    assert.deepEqual(replayTranscript(W, t), { ok: true, steps: 8 });
    // the eight lines of §8.4, in full (the spec abbreviates the long ones with …)
    assert.deepEqual(t.steps.map((s) => s.text), [
        'move 9,5→9,7   enter square   message "An old woman by the Blue Spring waves you over."   set quiet-spring.waved',
        'op maud Talk-to   Elder Maud: "The Blue Spring has gone quiet. Not a drop since someone locked its cup in the Dwarf chest."   choose[1 "I\'ll get the cup out for you.", 2 "Not today."]',
        'choose 1   You: "I\'ll get the cup out for you."   Elder Maud: "Bless you. Here\'s the key. My fingers are too stiff for those drawers."   stage quiet-spring=find-cup; give maud-key',
        'op dwarf-chest Open   message "You slide open the bottom drawer. Inside is a dented tin cup."   give tin-cup; stage quiet-spring=fill-cup',
        'use tin-cup on blue-spring   message "The spring stays silent. Maybe it needs to know you first."',
        'op grey-window "Pray at"   message "You light a candle before the Grey Window. Its screen flickers, as if it remembers you."   set quiet-spring.prayed',
        'use tin-cup on blue-spring   message "You hold the cup under the spout. The Blue Spring gurgles and fills it."   take tin-cup; give spring-water; stage quiet-spring=bring-water',
        'op maud Talk-to   You: "Here, fresh from the Spring."   take spring-water; complete quiet-spring (+1 QP, +100 prayer XP)   Elder Maud: "Oh, that\'s the taste I remember. Thank you, dear."',
    ]);
    // re-recording the same inputs gives the file byte for byte (what `record-transcript` writes)
    const again = recordTranscript(W, { quest: t.quest, room: t.room, start: t.start, note: t.note }, recordInputs(t));
    assert.equal(canonicalJson(again), readFileSync(TRANSCRIPT_FILE, "utf8"));
});

test("a transcript that no longer matches fails replay at its step, and check reports rule transcript", () => {
    const t = JSON.parse(readFileSync(TRANSCRIPT_FILE, "utf8")) as Json;
    t.steps[5].events[0].lines = ["You light a candle."];
    const r = replayTranscript(W, t);
    assert.equal(r.ok, false);
    assert.equal(r.mismatch?.step, 5);
    assert.match(r.mismatch!.message, /step 6 \(op grey-window "Pray at"\) differs/);
    const dir = scratchCopy("tampered-transcript", (f) => (f.transcript = t));
    const c = checkSlugWithContent("hamlet", checkOpts(dir));
    assert.deepEqual(c.errors.map((e) => e.rule), ["transcript"]);
    assert.match(c.errors[0].at!, /world\/tests\/quiet-spring\.transcript\.json \$\.steps\[5\]/);
});

// ---------------------------------------------------------------- acceptance 2: the search

test("acceptance: the search finds the hamlet quest's 5-action path (talk and accept, open, pray, use, talk)", () => {
    const r = searchQuest(W, "quiet-spring");
    assert.equal(r.status, "complete");
    if (r.status !== "complete") return;
    assert.deepEqual(r.path.map((p) => p.text), ["Talk-to Elder Maud (choose 1)", "Open dwarf-chest", "Pray at grey-window", "Use tin-cup on blue-spring", "Talk-to Elder Maud"]);
    assert.deepEqual(r.path[0].move, { kind: "op", room: "hamlet", target: { npc: "maud" }, label: "Talk-to", choices: [1] });
});

test("the search is deterministic: the same world gives the same result, path and state count", () => {
    assert.deepEqual(searchQuest(W, "quiet-spring"), searchQuest(copyWorld(W), "quiet-spring"));
});

test("the Strength 10 alternative is a dead end (Strength is not trainable) but the key makes the quest finishable", () => {
    const w = copyWorld(W);
    w.world.manifest!.skills.strength.trainable = true;
    const r = searchQuest(w, "quiet-spring");
    // with Strength trainable the key is still the shorter way: training would be an extra action
    assert.equal(r.status === "complete" && r.path.length, 5);
});

// ---------------------------------------------------------------- acceptance 3: a chest with no way in

test("acceptance: without the key and the Strength alternative, check fails quest-complete naming the chest", () => {
    const dir = scratchCopy("no-key", (f) => {
        const check = f.content.objects["dwarf-chest"].ops[0].run.nodes.check;
        check[2].if = { has: "maud-key" }; // the key gate's Strength alternative removed
        f.maud.nodes.accept[1].do = [{ stage: "quiet-spring", to: "find-cup" }]; // and Maud no longer gives the key
        f.transcript = null; // the recorded run is of the quest as it was (it would fail `transcript` too)
    });
    const c = checkSlugWithContent("hamlet", checkOpts(dir));
    assert.equal(c.ok, false);
    assert.deepEqual([...new Set(c.errors.map((e) => e.rule))], ["quest-complete"]);
    const e = c.errors[0];
    assert.equal(e.at, "world/quests/quiet-spring.json $");
    assert.match(e.message, /dwarf-chest/);
    assert.match(e.message, /no further than step "find-cup"/);
    assert.match(e.message, /nothing in the world gives maud-key/);
    console.log(`  ${e.message}`);
    assert.equal(c.info.content?.completion?.["quiet-spring"].status, "impossible");
});

test("with the key gone but Strength trainable, the search trains Strength to 10 instead", () => {
    const w = copyWorld(W);
    (maud(w).nodes.accept[1] as { do: Effect[] }).do = [{ stage: "quiet-spring", to: "find-cup" }];
    assert.equal(searchQuest(w, "quiet-spring").status, "impossible");
    w.world.manifest!.skills.strength.trainable = true;
    const r = searchQuest(w, "quiet-spring");
    assert.equal(r.status, "complete");
    if (r.status === "complete") assert.ok(r.path.some((p) => p.text === "Train Strength to 10"), JSON.stringify(r.path));
});

test("only the Strength way, untrainable: the reason says Strength can't be trained", () => {
    const w = copyWorld(W);
    (maud(w).nodes.accept[1] as { do: Effect[] }).do = [{ stage: "quiet-spring", to: "find-cup" }];
    const r = searchQuest(w, "quiet-spring");
    assert.equal(r.status, "impossible");
    if (r.status === "impossible") assert.match(r.reason, /Strength can't be trained yet/);
});

test("past the state bound the answer is unknown, never a pass", () => {
    const r = searchQuest(W, "quiet-spring", { maxStates: 3 });
    assert.equal(r.status, "unknown");
});

// ---------------------------------------------------------------- the conformance contract (§8.2)

test("contract: choose hides options whose if is false and numbers the shown ones 1..n; echo false is silent", () => {
    const w = copyWorld(W);
    maud(w).nodes.intro[1] = { choose: [
        { text: "Hidden.", if: { flag: "quiet-spring.prayed" }, goto: "bye" },
        { text: "I'll get the cup out for you.", goto: "accept", echo: false },
        { text: "Not today.", goto: "bye" },
    ] };
    const p = freshPlayer(w, "hamlet", { x: 9, y: 7 });
    const s = startOp(w, p, { npc: "maud" }, "Talk-to");
    s.next();
    const c = s.next();
    assert.deepEqual(c, { kind: "choose", prompt: 1, options: [{ index: 1, text: "I'll get the cup out for you." }, { index: 2, text: "Not today." }] });
    assert.equal(s.state, "choosing");
    assert.throws(() => s.choose(3), /option 3 is not shown/);
    s.choose(1);
    assert.deepEqual(s.next(), { kind: "say", who: "elder-maud", lines: ["Bless you. Here's the key. My fingers are too", "stiff for those drawers."] });
});

test("contract: do is atomic: a failing take after a complete applies nothing and stops the script", () => {
    const w = copyWorld(W);
    maud(w).nodes["hand-in"] = [{ do: [{ complete: "quiet-spring" }, { give: "tin-cup" }, { take: "spring-water" }] }, { say: "never said" }];
    const p = freshPlayer(w, "hamlet", { x: 9, y: 7 });
    p.quests["quiet-spring"] = "bring-water";
    const before = JSON.stringify(p);
    const ev = play(startOp(w, p, { npc: "maud" }, "Talk-to"));
    assert.deepEqual(ev, [{ kind: "rejected", reason: '"spring-water" is not carried' }, { kind: "end" }]);
    assert.equal(JSON.stringify(p), before);
});

test("contract: if is evaluated when reached; once sets its flag after run, as one more effects event", () => {
    const w = copyWorld(W);
    const p = freshPlayer(w, "hamlet", { x: 9, y: 5 });
    const [s, ...rest] = onMove(w, p, { x: 9, y: 7 });
    assert.equal(rest.length, 0);
    assert.equal(p.vars["quiet-spring.waved"], undefined);
    assert.deepEqual(play(s).map((e) => e.kind), ["trigger", "message", "effects", "end"]);
    assert.equal(p.vars["quiet-spring.waved"], 1);
    // once: walking out and in again fires nothing
    onMove(w, p, { x: 9, y: 5 });
    assert.deepEqual(onMove(w, p, { x: 9, y: 7 }), []);
    // arriving in the room on a tile in the square fires the enter trigger for a fresh player
    assert.equal(enterRoom(w, freshPlayer(w, "hamlet", { x: 0, y: 0 }), "hamlet", { x: 9, y: 8 }).length, 1);
});

test("contract: wait is an event in ticks; an op gate with otherwise says it; an unknown use says nothing interesting", () => {
    const w = copyWorld(W);
    w.rooms.hamlet.content.objects!["grey-window"].ops![0].run = [{ wait: 3 }, { message: "done" }];
    const p = freshPlayer(w, "hamlet", { x: 4, y: 9 });
    assert.deepEqual(play(startOp(w, p, { placement: "grey-window" }, "Pray at")), [{ kind: "wait", ticks: 3 }, { kind: "message", lines: ["done"] }, { kind: "end" }]);
    p.carried["tin-cup"] = 1;
    assert.deepEqual(play(startItemOn(w, p, "tin-cup", { placement: "blue-spring" })), [{ kind: "message", lines: ["Nothing happens."] }, { kind: "end" }]);
    assert.deepEqual(play(startItemOn(w, p, "tin-cup", { placement: "dwarf-chest" })), [{ kind: "message", lines: ["Nothing interesting happens."] }, { kind: "end" }]);
    assert.equal(play(startOp(w, p, { placement: "dwarf-chest" }, "Kick"))[0].kind, "rejected");
});

test("the simulator modules are pure: no Node or DOM API, no randomness, no clock", () => {
    for (const f of ["sim.ts", "search.ts", "transcript.ts", "script.ts", "../../../kit/src/chatbox.ts", "../../../kit/src/conditions.ts", "../../../kit/src/exchange.ts"]) {
        const src = readFileSync(path.join(REPO_ROOT, "packages/world-authoring/src/content", f), "utf8");
        const imports = [...src.matchAll(/^import .* from ["']([^"']+)["'];$/gm)].map((m) => m[1]);
        for (const i of imports) assert.match(i, /^(\.\/(sim|search|transcript|script|types)\.ts|@runic\/kit\/(chatbox|conditions|exchange))$/, `${f} imports ${i}`);
        assert.doesNotMatch(src, /Math\.random|Date\b|performance\.|process\.|setTimeout|setInterval|crypto|window\.|document\./, f);
    }
});

// ---------------------------------------------------------------- acceptance 4: 1,000 random walks

/** mulberry32: a seeded PRNG for the test (the simulator itself draws no randomness) */
function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** The state effects may change (position is not an effect). */
const effectState = (p: TestPlayer) => JSON.stringify({ ...p, at: undefined, room: undefined });

/** An independent reference for what a whole `do` does to a player (the property's oracle). */
function reference(w: SimWorld, p0: TestPlayer, effects: Effect[]): TestPlayer {
    const p = clonePlayer(p0);
    for (const e of effects) {
        if ("give" in e) p.carried[e.give] = (p.carried[e.give] ?? 0) + (e.qty ?? 1);
        else if ("take" in e) {
            const n = (p.carried[e.take] ?? 0) - (e.qty ?? 1);
            if (n < 0) throw new Error("the simulator applied a take of something not carried");
            if (n === 0) delete p.carried[e.take];
            else p.carried[e.take] = n;
        } else if ("set" in e) p.vars[e.set] = e.to === true ? 1 : e.to === false ? 0 : e.to;
        else if ("add" in e) p.vars[e.add] = (p.vars[e.add] ?? 0) + e.by;
        else if ("stage" in e) p.quests[e.stage] = e.to;
        else if ("complete" in e) {
            const q = w.world.quests.get(e.complete)!;
            p.quests[e.complete] = "done";
            p.questPoints += q.rewards.questPoints ?? 0;
            for (const x of q.rewards.xp ?? []) p.xp[x.skill] = (p.xp[x.skill] ?? 0) + x.amount;
            for (const x of q.rewards.items ?? []) p.carried[x.item] = (p.carried[x.item] ?? 0) + (x.qty ?? 1);
        } else if ("xp" in e) p.xp[e.xp] = (p.xp[e.xp] ?? 0) + e.amount;
        else throw new Error(`no reference for ${JSON.stringify(e)}`);
    }
    return p;
}

test("acceptance: 1,000 random walks never apply a partial do (effects are atomic; only effects write)", () => {
    // three worlds: the hamlet; its hand-in with no `has` gate (a take that can fail); and a hand-in whose failing
    // take comes after a complete and a give (a partial apply would finish the quest)
    const ungated = copyWorld(W);
    maud(ungated).nodes["hand-in"].shift();
    const late = copyWorld(W);
    maud(late).nodes["hand-in"] = [{ say: "Here, fresh from the Spring.", who: "player" }, { do: [{ complete: "quiet-spring" }, { give: "maud-key" }, { take: "spring-water" }] }];
    const worlds = [W, ungated, late];
    const items = ["maud-key", "tin-cup", "spring-water"];
    const steps: Array<string | null> = [null, "find-cup", "fill-cup", "bring-water", "done"];
    const targets = [{ npc: "maud" }, { placement: "dwarf-chest" }, { placement: "blue-spring" }, { placement: "grey-window" }];
    const labels = ["Talk-to", "Open", "Drink", "Pray at", "Kick"];
    const rand = rng(0x5eed);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
    const seen = { walks: 0, events: 0, effects: 0, rejected: 0, rejectedDo: 0, completes: 0 };
    for (let walk = 0; walk < 1000; walk++) {
        const w = worlds[walk % worlds.length];
        const p = freshPlayer(w, "hamlet", { x: pick([9, 3]), y: pick([5, 7]) });
        p.quests["quiet-spring"] = pick(steps) as TestPlayer["quests"][string];
        for (const it of items) if (rand() < 0.4) p.carried[it] = 1 + Math.floor(rand() * 2);
        if (rand() < 0.5) p.vars["quiet-spring.prayed"] = 1;
        if (rand() < 0.3) p.skills.strength = 10;
        for (let a = 0; a < 12; a++) {
            const r = rand();
            let sessions: Session[];
            if (r < 0.15) sessions = onMove(w, p, { x: pick([9, 3, 12]), y: pick([5, 7, 9]) });
            else if (r < 0.45) sessions = [startItemOn(w, p, pick(items), pick(targets))];
            else {
                const t = pick(targets);
                sessions = [startOp(w, p, t, t.npc ? "Talk-to" : pick(labels))];
            }
            for (const s of sessions) {
                for (let n = 0; n < 200; n++) {
                    const before = clonePlayer(p);
                    const e = s.next();
                    seen.events++;
                    if (e.kind === "effects") {
                        seen.effects++;
                        if (e.applied.some((x) => "complete" in x)) seen.completes++;
                        assert.equal(effectState(p), effectState(reference(w, before, e.applied)), `walk ${walk}: ${JSON.stringify(e)}`);
                    } else {
                        // a rejected do, and every other event, leaves the state as it was
                        if (e.kind === "rejected") {
                            seen.rejected++;
                            if (n > 0 && /^"spring-water" is not carried$/.test(e.reason)) seen.rejectedDo++; // a do that failed mid-script (not a refused start)
                        }
                        assert.equal(effectState(p), effectState(before), `walk ${walk}: ${e.kind} changed the state`);
                    }
                    if (e.kind === "end") break;
                    if (e.kind === "choose") s.choose(pick(e.options).index);
                }
            }
        }
        seen.walks++;
    }
    console.log(`  random walks: ${JSON.stringify(seen)}`);
    assert.equal(seen.walks, 1000);
    // the property was exercised: transactions applied, and multi-effect ones (take + complete) rejected
    assert.ok(seen.effects > 500 && seen.rejectedDo > 50 && seen.completes > 20, JSON.stringify(seen));
});

test("the state key leaves out what no condition reads (position, XP, swaps)", () => {
    const p = freshPlayer(W, "hamlet", { x: 1, y: 1 });
    const q = clonePlayer(p);
    Object.assign(q, { at: { x: 5, y: 5 }, xp: { prayer: 100 }, swaps: { "hamlet/blue-spring": null } });
    assert.equal(stateKey(p), stateKey(q));
    q.vars["quiet-spring.prayed"] = 1;
    assert.notEqual(stateKey(p), stateKey(q));
});

// ---------------------------------------------------------------- scratch copies for check

const scratch = mkdtempSync(path.join(os.tmpdir(), "content-sim-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const LOCK: IdsLock = JSON.parse(readFileSync(path.join(WORLD, "ids.lock.json"), "utf8"));
const checkOpts = (dir: string) => ({ roomsDir: path.join(dir, "rooms"), lib, regionsFile: false as const, overlaps: false, writeLock: false, lockBase: LOCK });

/** Connected rooms and world/ copied with one change (content.json, maud.json, the transcript). */
function scratchCopy(name: string, mutate: (f: { content: Json; maud: Json; transcript: Json }) => void): string {
    const dir = path.join(scratch, name);
    // Keep exit destinations present while isolating the mutated quest content.
    cpSync(ROOMS, path.join(dir, "rooms"), { recursive: true });
    cpSync(WORLD, path.join(dir, "world"), { recursive: true });
    const p = { content: path.join(dir, "rooms/hamlet/content.json"), maud: path.join(dir, "world/dialogue/maud.json"), transcript: path.join(dir, "world/tests/quiet-spring.transcript.json") };
    const f = { content: JSON.parse(readFileSync(p.content, "utf8")), maud: JSON.parse(readFileSync(p.maud, "utf8")), transcript: JSON.parse(readFileSync(p.transcript, "utf8")) };
    mutate(f);
    for (const k of ["content", "maud", "transcript"] as const) {
        if (f[k] === null) rmSync(p[k]);
        else writeFileSync(p[k], JSON.stringify(f[k], null, 2));
    }
    return dir;
}
