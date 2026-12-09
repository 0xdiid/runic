// The deterministic fake provider: what "Describe it" runs against when there is no key file, and what the
// tests drive. It reads the request the way the real model would (the KIND and STYLE PACK lines, the <room>
// block, the <request>, tool results with is_error, images for the review) and answers with schema-valid
// tool calls built from the real library and the style packs: in the adventure pack a campfire with log
// seats, a forest clearing with a hut, a well and a fence, and stone wells / campfires / fences as objects;
// in the office pack (the prologue rooms) a break nook of library furniture. Usage is synthesised from the
// request size (bytes / 3.5) so costs and budgets work.
//
// Scripted switches in the prompt (tests and the UI's mockup states):
//   "forty" / "40" / "hundred"   → feasible: false (an unfittable request: a friendly error, no change)
//   [force-check-fail]           → the first submission breaks a check rule (overlap / spawn on a solid
//                                   object); the repair after the service's errors is correct
//   [always-fail]                → every submission breaks the check (the repairs run out); also in a refinement
//   [force-object-fail]          → variant B first has two interpenetrating parts; fixed after the errors
//   [review-fix]                 → after the renders, variant C is resubmitted once
//   [wrong-style]                → objects use the other pack (validation rejects them)
//   [no-tool]                    → the first reply is text only (the loop nudges)
//   [refuse]                     → stop_reason "refusal"

import type Anthropic from "@anthropic-ai/sdk";

import { libraryObjects } from "../../../../../packages/world-authoring/src/objects/library.ts";
import type { BlockPart, ObjectSpec, RoundPart } from "../../../../../packages/world-authoring/src/objects/dsl.ts";
import type { Room } from "../../../src/model/room.ts";
import { footprintTiles } from "../../../src/model/rules.ts";
import { Library as CbLibrary } from "../../../../../packages/world-authoring/src/room.ts";
import { estimateTokens } from "./context.ts";
import type { Provider, ProviderReply, ProviderRequest } from "./provider.ts";
import type { AiOp, AiPlacement, SubmitChanges, SubmitObject, SubmitRoom } from "./tools.ts";
import { editorLibrary } from "./translate.ts";

type Block = Anthropic.Beta.BetaContentBlockParam;

const textOf = (content: Anthropic.Beta.BetaMessageParam["content"]): string => (typeof content === "string" ? content : content.map((b) => (b.type === "text" ? b.text : "")).join("\n"));

export class FakeProvider implements Provider {
    readonly name = "fake" as const;
    /** every request, as sent (tests read them) */
    readonly calls: ProviderRequest[] = [];
    private readonly warm = new Set<string>();
    private n = 0;
    private readonly latencyMs: number;

    constructor(opts: { latencyMs?: number } = {}) {
        this.latencyMs = opts.latencyMs ?? 0;
    }

    async send(req: ProviderRequest, signal?: AbortSignal): Promise<ProviderReply> {
        this.calls.push({ ...req, messages: [...req.messages] });
        if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));
        if (signal?.aborted) throw Object.assign(new Error("cancelled"), { name: "AbortError" });
        const first = textOf(req.messages[0].content);
        const prompt = /<request>\n([\s\S]*?)\n<\/request>/.exec(first)?.[1] ?? "";
        const last = req.messages[req.messages.length - 1];
        const lastBlocks: Block[] = typeof last.content === "string" ? [{ type: "text", text: last.content }] : (last.content as Block[]);
        const lastText = lastBlocks.map((b) => (b.type === "text" ? b.text : "")).join("\n");
        const repairing = lastBlocks.some((b) => b.type === "tool_result" && b.is_error);
        const reviewing = lastBlocks.some((b) => b.type === "image");
        const refining = /Refine your proposal/.test(lastText);
        const refineText = refining ? lastText : "";
        const assistantTurns = req.messages.filter((m) => m.role === "assistant").length;
        const kind = /KIND: (changes|room|object)/.exec(first)?.[1] ?? "changes";
        const pack = /STYLE PACK: ([a-z-]+)/.exec(first)?.[1] ?? "adventure";
        const branch = new Set([...first.matchAll(/^([a-z][A-Za-z0-9]+) \| /gm)].map((m) => m[1]));
        const content: Anthropic.Beta.BetaContentBlock[] = [{ type: "thinking", thinking: "", signature: `fake-signature-${this.n}` } as Anthropic.Beta.BetaContentBlock];
        let stop: Anthropic.Beta.BetaStopReason = "tool_use";
        const tool = (name: string, input: unknown) => content.push({ type: "tool_use", id: `toolu_fake_${++this.n}`, name, input } as Anthropic.Beta.BetaContentBlock);
        const say = (text: string) => content.push({ type: "text", text, citations: null } as Anthropic.Beta.BetaContentBlock);
        const always = JSON.stringify(req.messages).includes("[always-fail]"); // in the prompt or any refinement
        const firstTry = !repairing && assistantTurns === 0;
        const style = prompt.includes("[wrong-style]") ? (pack === "office" ? "adventure" : "office") : pack;

        if (prompt.includes("[refuse]")) {
            stop = "refusal";
        } else if (prompt.includes("[no-tool]") && assistantTurns === 0) {
            say("I would put a campfire in the middle of the clearing.");
            stop = "end_turn";
        } else if (kind === "changes") {
            // on a refinement the service sends the room as it is now: use that one
            const rooms = [...(first + "\n" + lastText).matchAll(/<room>\n([\s\S]*?)\n<\/room>/g)];
            const room = JSON.parse(rooms[rooms.length - 1]?.[1] ?? "null") as Room;
            const broken = always || (prompt.includes("[force-check-fail]") && firstTry);
            tool("submit_changes", pack === "office" ? officeChanges(room, prompt, refineText, broken) : adventureChanges(room, prompt, refineText, broken, branch, style));
        } else if (kind === "room") {
            const taken = new Set((/Other rooms: (.*)/.exec(first)?.[1] ?? "").split("; ").map((s) => s.split(" ")[0]).filter(Boolean));
            const broken = always || (prompt.includes("[force-check-fail]") && firstTry);
            tool("submit_room", /\b(woods?|riverside|river|hillside|vista)\b/i.test(prompt) ? woodRoom(prompt, taken, broken) : clearingRoom(prompt, taken, broken, style, branch));
        } else if (reviewing) {
            if (prompt.includes("[review-fix]")) tool("submit_object", { variant: "C", spec: objectVariant(prompt, "C", false, style, true, branch) } satisfies SubmitObject);
            else {
                say("ACCEPT");
                stop = "end_turn";
            }
        } else if (repairing) {
            const failed = lastBlocks.flatMap((b) => (b.type === "tool_result" && b.is_error ? [/"variant":"([ABC])"/.exec(String(b.content))?.[1] ?? "B"] : []));
            for (const v of failed) tool("submit_object", { variant: v as "A" | "B" | "C", spec: objectVariant(prompt, v, always, pack, false, branch) } satisfies SubmitObject);
        } else {
            for (const v of ["A", "B", "C"]) tool("submit_object", { variant: v as "A" | "B" | "C", spec: objectVariant(prompt + " " + refineText, v, always || (v === "B" && prompt.includes("[force-object-fail]")), style, false, branch) } satisfies SubmitObject);
        }
        // synthetic usage: the prefix is written once per model and prefix, then read
        const prefix = req.system.map((b) => b.text).join("\n") + JSON.stringify(req.tools);
        const prefixTokens = estimateTokens(prefix);
        const key = `${req.model}:${prefix.length}:${prefix.slice(-64)}`;
        const cold = !this.warm.has(key);
        this.warm.add(key);
        const stripped = JSON.stringify(req.messages, (k, v) => (k === "data" && typeof v === "string" ? "x".repeat(300) : v));
        const out = content.map((b) => (b.type === "tool_use" ? JSON.stringify(b.input) : b.type === "text" ? b.text : "")).join("");
        return {
            id: `msg_fake_${this.n}`,
            model: req.model,
            content,
            stopReason: stop,
            usage: { input: estimateTokens(stripped), output: estimateTokens(out) + 1_200, cacheRead: cold ? 0 : prefixTokens, cacheWrite: cold ? prefixTokens : 0 },
            refusal: stop === "refusal" ? "general_harms" : null,
        };
    }
}

// ------------------------------------------------------------------ changes

function grid(room: Room): { free: (x: number, y: number) => boolean; solid: Array<{ x: number; y: number }> } {
    const lib = editorLibrary(new CbLibrary());
    const taken = new Set<string>();
    const solid: Array<{ x: number; y: number }> = [];
    const objs = new Map(lib.objects.map((o) => [o.key, o]));
    for (const p of room.placements) {
        const o = objs.get(p.object);
        if (o && (!o.solid || (p.shape ?? o.shapes[0]) !== 10)) continue;
        for (const t of footprintTiles(p, lib)) {
            taken.add(`${t.x},${t.y}`);
            solid.push(t);
        }
    }
    taken.add(`${room.spawn.x},${room.spawn.y}`);
    return { free: (x, y) => x >= 1 && y >= 1 && x <= room.size.w - 2 && y <= room.size.h - 2 && !taken.has(`${x},${y}`), solid };
}

/** a 5 x 3 block of free tiles: seat, centrepiece, seat in the middle row; the rows above and below stay paths */
function findSpot(room: Room, free: (x: number, y: number) => boolean): { x: number; y: number } | null {
    for (let y = 2; y <= room.size.h - 3; y++) {
        for (let x = 3; x <= room.size.w - 4; x++) {
            let ok = true;
            for (let dx = -2; dx <= 2 && ok; dx++) for (let dy = -1; dy <= 1 && ok; dy++) ok = free(x + dx, y + dy);
            if (ok) return { x, y };
        }
    }
    return null;
}

const NO = { title: "", summary: "", ops: [], newObjects: [] };

function unfittable(room: Room, free: (x: number, y: number) => boolean, what: string): SubmitChanges {
    let n = 0;
    for (let x = 1; x < room.size.w - 1; x++) for (let y = 1; y < room.size.h - 1; y++) if (free(x, y)) n++;
    const left = Math.floor(n * 0.6);
    return { feasible: false, reason: `Forty ${what} need about forty free tiles; this room has ${left} left once the paths are kept clear.`, suggestion: `${Math.max(1, Math.floor(left / 3))} ${what}`, ...NO };
}

function adventureChanges(room: Room, prompt: string, refineText: string, broken: boolean, branch: Set<string>, style: string): SubmitChanges {
    const { free, solid } = grid(room);
    if (/\b(40|forty|hundred)\b/i.test(prompt)) return unfittable(room, free, "campfires");
    const spot = findSpot(room, free);
    if (!spot) return { feasible: false, reason: "There is no open ground left for a campfire and seats; every free tile is a path.", suggestion: "a single log seat", ...NO };
    const fewer = /fewer|one log|less/i.test(refineText);
    const newObjects: ObjectSpec[] = [];
    const need = (key: string, make: () => ObjectSpec) => {
        if (!branch.has(key) && !libraryObjects().some((o) => o.key === key)) newObjects.push({ ...make(), style });
    };
    need("campfire", () => objectVariant("campfire", "A", false, "adventure"));
    need("logSeat", () => logSeat());
    const ops: AiOp[] = [];
    const place = (object: string, x: number, y: number, rot: number) => ops.push({ type: "place", placement: { object, x, y, rot, shape: -1 } });
    const fire = broken && solid.length ? solid[0] : spot;
    place("campfire", fire.x, fire.y, 0);
    place("logSeat", spot.x - 1, spot.y, 3);
    if (!fewer) place("logSeat", spot.x + 1, spot.y, 1);
    ops.push({ type: "setSpecial", key: "campfire", x: fire.x, y: fire.y, say: "The fire pops. Somebody has left a potato in the embers, slightly too long ago." });
    return {
        feasible: true,
        reason: "",
        suggestion: "",
        title: fewer ? "A campfire with one log" : "A campfire with log seats",
        summary: `A stone-ringed campfire in the open ground with ${fewer ? "a log" : "two logs"} to sit on${newObjects.length ? `; ${newObjects.map((o) => o.name.toLowerCase()).join(" and ")} made for this request` : ""}.`,
        ops,
        newObjects,
    };
}

function officeChanges(room: Room, prompt: string, refineText: string, broken: boolean): SubmitChanges {
    const { free, solid } = grid(room);
    if (/\b(40|forty|hundred)\b/i.test(prompt)) return unfittable(room, free, "desks");
    const spot = findSpot(room, free);
    if (!spot) return { feasible: false, reason: "There is no open floor left for a table and chairs; every free tile is an aisle.", suggestion: "a potted plant", ...NO };
    const fewer = /fewer|one chair|less/i.test(refineText);
    const ops: AiOp[] = [];
    const place = (object: string, x: number, y: number, rot: number) => ops.push({ type: "place", placement: { object, x, y, rot, shape: -1 } });
    const table = broken && solid.length ? solid[0] : spot;
    place("roundTable", table.x, table.y, 0);
    place("guestChair", spot.x - 1, spot.y, 3);
    if (!fewer) place("guestChair", spot.x + 1, spot.y, 1);
    place("plant", spot.x + 2, spot.y + 1, 0);
    return { feasible: true, reason: "", suggestion: "", title: fewer ? "Break nook, one chair" : "A small break nook", summary: `A round table with ${fewer ? "a chair" : "two chairs"} and a plant in the open floor.`, ops, newObjects: [] };
}

// ------------------------------------------------------------------ rooms

function clearingRoom(prompt: string, taken: Set<string>, broken: boolean, style: string, branch: Set<string>): SubmitRoom {
    let slug = /clearing/i.test(prompt) ? "forest-clearing" : /village|green/i.test(prompt) ? "village-green" : "new-place";
    for (let i = 2; taken.has(slug); i++) slug = `${slug.replace(/-\d+$/, "")}-${i}`;
    const p = (object: string, x: number, y: number, rot: number): AiPlacement => ({ object, x, y, rot, shape: -1 });
    // objects the room's draft already has are reused, the rest are made for it
    const wanted = [fence(), hut(), objectVariant("stone well", "A", false, "adventure"), objectVariant("campfire", "A", false, "adventure")].map((o) => ({ ...o, style }));
    const have = (k: string) => branch.has(k) || libraryObjects().some((o) => o.key === k);
    const newObjects = wanted.filter((o) => !have(o.key));
    return {
        feasible: true,
        reason: "",
        suggestion: "",
        title: "A forest clearing with a hut",
        summary: "A grassy clearing inside a wooden fence: a thatched hut in the north-west corner, a stone well, and a campfire in the middle. You arrive at the south fence.",
        slug,
        name: "Forest Clearing",
        size: { w: 14, h: 12 },
        floorDefault: "grass",
        floorTiles: [],
        shell: wanted[0].key,
        placements: [p(wanted[1].key, 2, 7, 0), p(wanted[2].key, 10, 8, 0), p(wanted[3].key, 7, 5, 0)],
        spawn: broken ? { x: 10, y: 8, facing: "north" } : { x: 7, y: 1, facing: "north" },
        specials: [{ key: "well", x: 10, y: 8, say: "You drop a pebble in. Some time later, a polite splash." }],
        narration: { enter: ["Birdsong, woodsmoke, and the creak of a winch nobody is turning."], look: ["A clearing in the forest. Someone lives here, and keeps the grass short with great dedication."] },
        exits: [],
        vista: null,
        newObjects,
    };
}

/** An exterior room (ADR 0016): a 40 x 40 wood with a vista, sized to "a big wood by a river". */
function woodRoom(prompt: string, taken: Set<string>, broken: boolean): SubmitRoom {
    let slug = "riverside-wood";
    for (let i = 2; taken.has(slug); i++) slug = `riverside-wood-${i}`;
    const placements: AiPlacement[] = [];
    const trees = ["oakTree", "pineTree"];
    for (let x = 2; x < 38; x += 5) for (let y = 3; y < 38; y += 6) if (Math.abs(x - 20) > 4 || Math.abs(y - 20) > 4) placements.push({ object: trees[(x + y) % 2], x, y, rot: (x * 7 + y) % 4, shape: -1 });
    placements.push({ object: "rock", x: 22, y: 22, rot: 0, shape: -1 });
    void prompt;
    return {
        feasible: true,
        reason: "",
        suggestion: "",
        title: "A wood by a river",
        summary: "A wide old wood with a clearing at its heart; beyond its edges the trees go on, hills rise to the north and a river runs to the east.",
        slug,
        name: "Riverside Wood",
        size: { w: 40, h: 40 },
        vista: { sides: { north: "hills", east: "river", south: "forest", west: "forest" }, seed: 0 },
        floorDefault: "meadow",
        floorTiles: [{ tile: "20,0", floor: "path" }, { tile: "20,1", floor: "path" }, { tile: "20,2", floor: "path" }],
        shell: "none",
        placements,
        spawn: broken ? { x: 22, y: 22, facing: "north" } : { x: 20, y: 1, facing: "north" },
        specials: [{ key: "rock", x: 22, y: 22, say: "A rock with a dry patch on top, just big enough to sit on." }],
        narration: { enter: ["The trees close in behind you, and the noise of the world goes with them."], look: ["Old trees in every direction. Somewhere east, water."] },
        exits: [],
        newObjects: [],
    };
}

// ------------------------------------------------------------------ objects

const block = (prim: BlockPart["prim"], min: BlockPart["min"], max: BlockPart["max"], colour: string, extra: Partial<BlockPart> = {}): BlockPart => ({ prim, min, max, bevel: 0, colour, faces: [], skip: [], insets: [], flat: false, alpha: 0, ...extra });
const round = (centre: RoundPart["centre"], yMin: number, yMax: number, radius: number, colour: string, extra: Partial<RoundPart> = {}): RoundPart => ({ prim: "cylinder", centre, yMin, yMax, radius, radiusTop: radius, segments: 8, colour, top: "", flat: false, alpha: 0, ...extra });

const base = (key: string, name: string, note: string, parts: ObjectSpec["parts"], extra: Partial<ObjectSpec> = {}): ObjectSpec => ({
    key,
    style: "adventure",
    name,
    category: "furniture",
    footprint: { w: 1, h: 1 },
    placement: "normal",
    solid: true,
    interactive: true,
    actions: ["Look at"],
    lighting: "office",
    budget: 160,
    note,
    parts,
    ...extra,
});

function logSeat(): ObjectSpec {
    return base("logSeat", "Log seat", "a split log on two stubby stones", [block("box", [-44, 0, -12], [-28, 18, 12], "stoneDark", { skip: ["top"] }), block("box", [28, 0, -12], [44, 18, 12], "stoneDark", { skip: ["top"] }), block("box", [-50, 18, -14], [50, 40, 14], "bark", { faces: [{ face: "top", colour: "oakLight" }] })], { budget: 60 });
}

function fence(): ObjectSpec {
    return base("woodenFence", "Wooden fence", "two square posts and two rails on the tile's west edge", [
        block("box", [-64, 0, -62], [-54, 90, -52], "oakDark", { faces: [{ face: "top", colour: "oak" }] }),
        block("box", [-64, 0, 52], [-54, 90, 62], "oakDark", { faces: [{ face: "top", colour: "oak" }] }),
        block("box", [-62, 56, -52], [-56, 68, 52], "plank", { skip: ["nz", "pz"] }),
        block("box", [-62, 22, -52], [-56, 34, 52], "plank", { skip: ["nz", "pz"] }),
    ], { category: "wall", placement: "wall", interactive: false, actions: [], budget: 60 });
}

function hut(): ObjectSpec {
    return base("thatchedHut", "Thatched hut", "a plank hut with a pyramid of thatch (3x3)", [
        block("box", [-150, 0, -150], [150, 120, 150], "plank", { skip: ["top"], insets: [{ face: "nz", u0: -30, u1: 30, v0: 0, v1: 90, colour: "oakDark" }, { face: "px", u0: -40, u1: 40, v0: 50, v1: 90, colour: "soot" }] }),
        { prim: "cone", centre: [0, 0], yMin: 120, yMax: 230, radius: 190, radiusTop: 0, segments: 4, colour: "thatch", top: "", flat: true, alpha: 0 },
    ], { footprint: { w: 3, h: 3 }, budget: 120 });
}

const STOP = new Set(["a", "an", "the", "with", "and", "for", "of", "new", "object", "make", "me", "small", "big", "some", "on", "in", "to", "that", "is", "it", "little", "roof", "logs", "around"]);

/** camelCase key from the request's words, not clashing with the library. */
export function keyFor(prompt: string, taken: Set<string> = new Set()): { key: string; name: string } {
    const words = prompt.toLowerCase().replace(/\[[^\]]*\]/g, " ").replace(/refine your proposal[\s\S]*/, " ").split(/[^a-z]+/).filter((w) => w.length > 1 && !STOP.has(w)).slice(0, 2);
    if (!words.length) words.push("thing");
    let key = words[0] + words.slice(1).map((w) => w[0].toUpperCase() + w.slice(1)).join("");
    if (key.length < 3) key += "Item";
    if (taken.has(key) || libraryObjects().some((o) => o.key === key)) key += "Gen";
    const name = words.join(" ");
    return { key: key.slice(0, 32), name: (name[0].toUpperCase() + name.slice(1)).slice(0, 32) };
}

/**
 * A variant of the object the prompt asks for: a campfire, a fence or (by default) a stone well, built from
 * the adventure palette; the office pack gets a crate of office colours. `broken`: two parts interpenetrate.
 */
export function objectVariant(prompt: string, variant: string, broken: boolean, style = "adventure", reviewed = false, taken: Set<string> = new Set()): ObjectSpec {
    const { key, name } = keyFor(prompt, taken);
    const parts: ObjectSpec["parts"] = [];
    let extra: Partial<ObjectSpec> = {};
    if (style === "office") {
        parts.push(block("box", [-40, 0, -30], [40, 70, 30], "wood", { skip: ["top"] }), block("box", [-44, 70, -34], [44, 76, 34], "greyMetal"));
    } else if (/shrine|monitor|relic/i.test(prompt)) {
        // an adopted relic (the 30% of docs/world/00-tech-meets-runescape.md): a CRT honoured on a stone plinth
        extra = { budget: 120 };
        parts.push(block("box", [-44, 0, -40], [44, 40, 40], variant === "B" ? "cobble" : "stoneDark", { faces: [{ face: "top", colour: "stone" }], flat: true }));
        parts.push(block("box", [-24, 40, -12], [24, variant === "C" ? 90 : 84, 30], "relicBeige", { skip: ["bottom"], insets: [{ face: "nz", u0: -18, u1: 18, v0: 48, v1: 78, colour: variant === "C" ? "runeGlow" : "relicScreen" }] }));
        parts.push(round([-36, -30], 40, 58, 4, "candleWax", { top: "torchFlame", segments: 5, flat: true }), round([36, -30], 40, 52, 4, "candleWax", { top: "torchFlame", segments: 5, flat: true }));
    } else if (/campfire|fire/i.test(prompt)) {
        extra = { lighting: "glow", budget: 80 };
        parts.push(round([0, 0], 0, 12, variant === "B" ? 40 : 44, variant === "C" ? "stone" : "stoneDark", { radiusTop: 40, top: "ash", flat: true }));
        parts.push({ prim: "cone", centre: [0, 0], yMin: 12, yMax: variant === "C" ? (reviewed ? 56 : 76) : 62, radius: 22, radiusTop: 0, segments: 5, colour: variant === "B" ? "ember" : "torchFlame", top: "", flat: true, alpha: 0 });
        parts.push(block("box", [24, 12, -6], [38, 22, 6], "bark", { skip: ["bottom"] }), block("box", [-38, 12, -6], [-24, 22, 6], "bark", { skip: ["bottom"] }));
    } else if (/fence|wall|palisade/i.test(prompt)) {
        extra = { category: "wall", placement: "wall", interactive: false, actions: [], budget: 60 };
        const h = variant === "C" ? 110 : 90;
        parts.push(block("box", [-64, 0, -62], [-54, h, -52], variant === "B" ? "pine" : "oakDark"), block("box", [-64, 0, 52], [-54, h, 62], variant === "B" ? "pine" : "oakDark"));
        parts.push(block("box", [-62, h - 34, -52], [-56, h - 22, 52], "plank", { skip: ["nz", "pz"] }), block("box", [-62, 22, -52], [-56, 34, 52], "plank", { skip: ["nz", "pz"] }));
    } else {
        // a stone well: round (A, C) or square (B) rim, two posts, a winch beam, a little roof
        if (variant === "B") parts.push(block("box", [-50, 0, -50], [50, 60, 50], "cobble", { faces: [{ face: "top", colour: "waterDeep" }], insets: [{ face: "nz", u0: -50, u1: 50, v0: 28, v1: 32, colour: "mortar" }] }));
        else parts.push(round([0, 0], 0, 60, 52, variant === "C" ? "stoneLight" : "stone", { top: "waterDeep", flat: true }));
        const roofTop = variant === "C" && !reviewed ? 170 : 140;
        parts.push(block("box", [-48, 60, -4], [-40, 130, 4], "oakDark", { skip: ["bottom", "top"] }), block("box", [40, 60, -4], [48, 130, 4], "oakDark", { skip: ["bottom", "top"] }));
        parts.push(block("box", [-40, 104, -3], [40, 110, 3], "oak", { skip: ["px", "nx"] }));
        parts.push(block("box", [-58, 130, -34], [58, roofTop, 34], "thatchDark", { faces: [{ face: "top", colour: "thatch" }] }));
    }
    if (broken) parts.push(block("box", [-10, 2, -10], [10, 10, 10], style === "office" ? "black" : "iron")); // inside the base: an intersecting volume
    return base(key, name, `${name.toLowerCase()} (variant ${variant}), generated`, parts, { ...extra, style });
}
