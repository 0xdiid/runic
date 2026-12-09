// World format 2 (ADR 0017; spec §4.1, §4.5) from parsed files, with no file system: every document checked
// against its $defs entry of rooms/schema/content.schema.json (the caller passes the parsed schema). Problems
// come back as `content-schema` issues instead of being thrown, so `check` reports them like any other rule.
// The editor imports this module (as it imports vista.ts); content/load.ts reads the files from disk for
// cache-build and the service.

import { validateDef, type SchemaIssue } from "../schema.ts";
import type { Transcript } from "./transcript.ts";
import type { DialogueFile, IdsLock, ItemDef, NpcDef, Quest, RoomContent, VarsFile, World, WorldManifest } from "./types.ts";

/** A content issue: like a room `check` issue; `at` names the file (repo-relative) and the JSON path. */
export type ContentIssue = { rule: string; message: string; at?: string };

type Schema = Record<string, unknown>;

/** The document kinds of world format 2 and their $defs names. */
export const DOC_DEFS = {
    content: "RoomContent",
    world: "WorldManifest",
    item: "ItemFile",
    npc: "NpcFile",
    quest: "QuestFile",
    dialogue: "DialogueFile",
    vars: "VarsFile",
    lock: "IdsLock",
    transcript: "Transcript",
} as const;
export type DocKind = keyof typeof DOC_DEFS;

export function validateDoc(kind: DocKind, value: unknown, schema: Schema): SchemaIssue[] {
    return validateDef(schema, DOC_DEFS[kind], value);
}

export const emptyWorld = (): World => ({ manifest: null, items: new Map(), npcs: new Map(), quests: new Map(), dialogue: new Map(), vars: new Map(), lock: { schema: 1 } });

/** The files of a world, already parsed (`label` is what issues name, e.g. "world/items/tin-cup.json"). */
export type WorldFiles = {
    world?: { label: string; value: unknown };
    items?: Array<{ label: string; id: string; value: unknown }>;
    npcs?: Array<{ label: string; id: string; value: unknown }>;
    quests?: Array<{ label: string; id: string; value: unknown }>;
    dialogue?: Array<{ label: string; id: string; value: unknown }>;
    vars?: { label: string; value: unknown };
    lock?: { label: string; value: unknown };
};

/**
 * A world from parsed files. A document that fails its schema is reported and left out; a definition's `id`
 * must be its file name. A world with any file but no world.json is reported (format 2 needs its manifest).
 */
export function parseWorld(files: WorldFiles, schema: Schema): { world: World; issues: ContentIssue[] } {
    const world = emptyWorld();
    const issues: ContentIssue[] = [];
    const bad = (label: string, list: SchemaIssue[]) => {
        for (const i of list) issues.push({ rule: "content-schema", message: i.message, at: `${label} ${i.path}` });
        return list.length > 0;
    };
    if (files.world) {
        if (!bad(files.world.label, validateDoc("world", files.world.value, schema))) world.manifest = files.world.value as WorldManifest;
    } else if ((files.items?.length ?? 0) + (files.npcs?.length ?? 0) + (files.quests?.length ?? 0) + (files.dialogue?.length ?? 0) || files.vars || files.lock) {
        issues.push({ rule: "content-schema", message: "world/ has definitions but no world.json (format 2 needs its manifest)", at: "world/world.json" });
    }
    const defs = <T extends { id: string }>(kind: "item" | "npc" | "quest" | "dialogue", list: WorldFiles["items"], into: Map<string, T>) => {
        for (const f of list ?? []) {
            if (bad(f.label, validateDoc(kind, f.value, schema))) continue;
            const v = f.value as T;
            if (v.id !== f.id) {
                issues.push({ rule: "content-schema", message: `id "${v.id}" does not match the file name "${f.id}"`, at: `${f.label} $.id` });
                continue;
            }
            into.set(v.id, v);
        }
    };
    defs<ItemDef>("item", files.items, world.items);
    defs<NpcDef>("npc", files.npcs, world.npcs);
    defs<Quest>("quest", files.quests, world.quests);
    defs<DialogueFile>("dialogue", files.dialogue, world.dialogue);
    if (files.vars && !bad(files.vars.label, validateDoc("vars", files.vars.value, schema))) {
        for (const [k, v] of Object.entries((files.vars.value as VarsFile).vars)) world.vars.set(k, v);
    }
    if (files.lock && !bad(files.lock.label, validateDoc("lock", files.lock.value, schema))) world.lock = files.lock.value as IdsLock;
    return { world, issues };
}

/** A room's content from its parsed file: the schema, `room` is the slug, a conversation's `id` is its key. */
export function parseRoomContent(slug: string, value: unknown, schema: Schema, label = `rooms/${slug}/content.json`): { content: RoomContent | null; issues: ContentIssue[] } {
    const list = validateDoc("content", value, schema);
    if (list.length) return { content: null, issues: list.map((i) => ({ rule: "content-schema", message: i.message, at: `${label} ${i.path}` })) };
    const content = value as RoomContent;
    const issues: ContentIssue[] = [];
    if (content.room !== slug) issues.push({ rule: "content-schema", message: `room "${content.room}" does not match the directory "${slug}"`, at: `${label} $.room` });
    for (const [k, c] of Object.entries(content.dialogue ?? {})) if (c.id !== k) issues.push({ rule: "content-schema", message: `conversation id "${c.id}" does not match its key "${k}"`, at: `${label} $.dialogue.${k}.id` });
    return { content: issues.length ? null : content, issues };
}

/** Conformance transcripts (world/tests/*.transcript.json) from parsed files: schema-checked; a bad one is reported and left out. */
export function parseTranscripts(files: Array<{ label: string; value: unknown }>, schema: Schema): { transcripts: Array<{ label: string; transcript: Transcript }>; issues: ContentIssue[] } {
    const transcripts: Array<{ label: string; transcript: Transcript }> = [];
    const issues: ContentIssue[] = [];
    for (const f of files) {
        const list = validateDoc("transcript", f.value, schema);
        if (list.length) issues.push(...list.map((i) => ({ rule: "content-schema", message: i.message, at: `${f.label} ${i.path}` })));
        else transcripts.push({ label: f.label, transcript: f.value as Transcript });
    }
    return { transcripts, issues };
}

/** JSON with every object's keys sorted, 2-space indent, trailing newline: how the build writes world files. */
export function canonicalJson(value: unknown): string {
    const sort = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(sort);
        if (v !== null && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])]));
        return v;
    };
    return JSON.stringify(sort(value), null, 2) + "\n";
}
