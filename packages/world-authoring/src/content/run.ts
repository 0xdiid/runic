// `check <slug>` and `check-world` with the content pass (spec §9.1): load world/ and the rooms' content.json,
// allocate quest stage values into world/ids.lock.json (as `check` allocates a region into regions.json), and
// run content/check.ts. A room with neither content.json nor placement ids gets exactly the room check it got
// before world format 2: the same result object, byte for byte.

import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { checkSlug, Library, listRooms, loadRoom, type CheckOptions, type CheckResult, type Room } from "../room.ts";
import { allocateStages, checkWorldContent, describeSimulation, simWorldOf, type Completion, type ContentIssue, type ContentReport, type RoomInput } from "./check.ts";
import { roomFacts, libraryActions } from "./facts.ts";
import { canonicalJson, loadRoomContent, loadTranscripts, loadWorld, worldDirFor } from "./load.ts";
import type { SimWorld } from "./sim.ts";
import type { Transcript } from "./transcript.ts";
import type { IdsLock, RoomContent, World } from "./types.ts";

export type ContentOptions = CheckOptions & {
    roomsDir: string;
    /** world/ (default: <roomsDir>/../world) */
    worldDir?: string;
    /** the published lock the ids-lock rule compares against (default: not compared) */
    lockBase?: IdsLock | null;
    /** write new stage allocations to world/ids.lock.json (default true, like regions.json) */
    writeLock?: boolean;
};

export type ContentInfo = {
    format: 1 | 2;
    objects: number;
    npcs: number;
    items: number;
    zones: number;
    triggers: number;
    dialogue: number;
    quests: number;
    /** stage values newly written to world/ids.lock.json by this run */
    allocated: boolean;
    /** B2: each quest's completion search (absent when another content rule failed first) */
    completion?: Record<string, Completion>;
    /** B2: conformance transcripts replayed */
    transcripts?: number;
};

const hasIds = (room: Room) => room.placements.some((p) => p.id !== undefined);
const emptyContent = (slug: string): RoomContent => ({ schema: 1, room: slug });

type Loaded = { world: World; rooms: RoomInput[]; loadIssues: ContentIssue[]; allocated: boolean; transcripts: Array<{ label: string; transcript: Transcript }> };

/** Load the world and every room with content (or placement ids); allocate stage values. */
function loadAll(roomsDir: string, lib: Library, opts: ContentOptions, focus?: string): Loaded {
    const worldDir = opts.worldDir ?? worldDirFor(roomsDir);
    const { world, issues } = loadWorld(worldDir);
    const tests = loadTranscripts(worldDir);
    const loadIssues = [...issues, ...tests.issues];
    const rooms: RoomInput[] = [];
    for (const slug of listRooms(roomsDir)) {
        let room: Room;
        try {
            room = loadRoom(roomsDir, slug);
        } catch {
            continue; // a broken room file is its own check's problem
        }
        const c = loadRoomContent(roomsDir, slug);
        if (!c.exists && !hasIds(room)) continue;
        if (c.issues.length) {
            // another room's broken content.json does not stop this room's check; its own does
            if (focus === undefined || slug === focus) loadIssues.push(...c.issues);
            continue;
        }
        rooms.push({ content: c.content ?? emptyContent(slug), facts: roomFacts(room, lib) });
    }
    let allocated = false;
    if (world.manifest && !loadIssues.length) {
        const alloc = allocateStages(world, world.lock);
        if (alloc.changed) {
            world.lock = alloc.lock;
            if (opts.writeLock !== false && existsSync(worldDir)) {
                writeFileSync(path.join(worldDir, "ids.lock.json"), canonicalJson(alloc.lock));
                allocated = true;
            }
        }
    }
    return { world, rooms, loadIssues, allocated, transcripts: tests.transcripts };
}

/** The world the simulator plays, from disk: world/ and every room with content (for the CLI's search and recorder). */
export function loadSimWorld(opts: ContentOptions): { w: SimWorld; issues: ContentIssue[]; transcripts: Loaded["transcripts"] } {
    const loaded = loadAll(opts.roomsDir, opts.lib ?? new Library(), { ...opts, writeLock: false });
    return { w: simWorldOf(loaded.world, loaded.rooms), issues: loaded.loadIssues, transcripts: loaded.transcripts };
}

function info(world: World, content: RoomContent | null, allocated: boolean, rep: ContentReport): ContentInfo {
    const n = (o?: object) => Object.keys(o ?? {}).length;
    return {
        ...(rep.completion ? { completion: rep.completion } : {}),
        ...(rep.transcripts !== undefined ? { transcripts: rep.transcripts } : {}),
        format: world.manifest ? 2 : 1,
        objects: n(content?.objects),
        npcs: n(content?.npcs),
        items: n(content?.items),
        zones: n(content?.zones),
        triggers: n(content?.triggers),
        dialogue: n(content?.dialogue),
        quests: world.quests.size,
        allocated,
    };
}

/**
 * `check <slug>`: the room rules (room.ts checkSlug), then, when the room has a content.json or placement ids,
 * the content rules for it against the world (world-level rules included). Otherwise the room check alone.
 */
export function checkSlugWithContent(slug: string, opts: ContentOptions): CheckResult & { info: CheckResult["info"] & { content?: ContentInfo } } {
    const roomsDir = opts.roomsDir;
    const result = checkSlug(slug, opts);
    if (result.errors.some((e) => e.rule === "schema")) return result;
    const room = loadRoom(roomsDir, slug);
    const own = loadRoomContent(roomsDir, slug);
    if (!own.exists && !hasIds(room)) return result;
    const lib = opts.lib ?? new Library();
    const loaded = loadAll(roomsDir, lib, opts, slug);
    const rep: ContentReport = checkWorldContent({ world: loaded.world, rooms: loaded.rooms, actions: libraryActions(lib), lockBase: opts.lockBase, loadIssues: loaded.loadIssues, only: [slug], transcripts: loaded.transcripts });
    result.errors.push(...rep.errors);
    result.warnings.push(...rep.warnings);
    result.ok = result.errors.length === 0;
    return { ...result, info: { ...result.info, content: info(loaded.world, own.content, loaded.allocated, rep) } };
}

export type WorldCheckResult = { ok: boolean; errors: ContentIssue[]; warnings: ContentIssue[]; info: { format: 1 | 2; rooms: string[]; items: number; npcs: number; quests: number; dialogue: number; vars: number; allocated: boolean; completion?: Record<string, Completion>; transcripts?: number } };

/** `check-world`: the content rules over world/ and every room's content, all reported. */
export function checkWorld(opts: ContentOptions): WorldCheckResult {
    const roomsDir = opts.roomsDir;
    const lib = opts.lib ?? new Library();
    const loaded = loadAll(roomsDir, lib, opts);
    const rep = checkWorldContent({ world: loaded.world, rooms: loaded.rooms, actions: libraryActions(lib), lockBase: opts.lockBase, loadIssues: loaded.loadIssues, transcripts: loaded.transcripts });
    const w = loaded.world;
    const errors = rep.errors;
    const warnings = rep.warnings;
    return {
        ok: errors.length === 0,
        errors,
        warnings,
        info: { format: w.manifest ? 2 : 1, rooms: loaded.rooms.map((r) => r.facts.slug), items: w.items.size, npcs: w.npcs.size, quests: w.quests.size, dialogue: w.dialogue.size, vars: w.vars.size, allocated: loaded.allocated, ...(rep.completion ? { completion: rep.completion } : {}), ...(rep.transcripts !== undefined ? { transcripts: rep.transcripts } : {}) },
    };
}

export function describeWorldCheck(c: WorldCheckResult): string[] {
    const i = c.info;
    const out = [`${c.ok ? "OK" : "FAIL"} world (format ${i.format}): ${c.errors.length} error(s), ${c.warnings.length} warning(s)`, `  ${i.items} items, ${i.npcs} people, ${i.quests} quests, ${i.dialogue} conversations, ${i.vars} vars; rooms with content: ${i.rooms.join(", ") || "none"}${i.allocated ? "; stage values allocated in world/ids.lock.json" : ""}`];
    const sim = describeSimulation(i);
    if (sim) out.push(`  ${sim}`);
    for (const e of c.errors) out.push(`  error   [${e.rule}] ${e.message}${e.at ? ` (${e.at})` : ""}`);
    for (const w of c.warnings) out.push(`  warning [${w.rule}] ${w.message}${w.at ? ` (${w.at})` : ""}`);
    return out;
}

