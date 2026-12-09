// Loading world format 2 from disk (ADR 0017; spec §4.1, §4.5): world/ (world.json, items/, npcs/, quests/,
// dialogue/, vars.json, ids.lock.json) and rooms/<slug>/content.json, parsed and schema-checked by
// content/parse.ts. An absent world/ is format 1 (every room before B1) and an absent content.json is an empty
// one: both load as empty, without issues. Used by the CLI (check, build-room) and the builder
// service; the editor uses parse.ts with the files it already holds.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseRoomContent, parseTranscripts, parseWorld, type ContentIssue, type WorldFiles } from "./parse.ts";
import type { Transcript } from "./transcript.ts";
import type { RoomContent, World } from "./types.ts";

export { canonicalJson, emptyWorld, parseRoomContent, parseTranscripts, parseWorld, validateDoc, DOC_DEFS, type ContentIssue, type DocKind, type WorldFiles } from "./parse.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
export const CONTENT_SCHEMA_FILE = path.resolve(here, "../../schema/content.schema.json");

let schemaCache: Record<string, unknown> | undefined;
export function contentSchema(): Record<string, unknown> {
    schemaCache ??= JSON.parse(readFileSync(CONTENT_SCHEMA_FILE, "utf8")) as Record<string, unknown>;
    return schemaCache;
}

export const worldDirFor = (roomsDir: string): string => path.join(roomsDir, "..", "world");
export const contentFile = (roomsDir: string, slug: string): string => path.join(roomsDir, slug, "content.json");

function readJson(file: string, label: string, issues: ContentIssue[]): { ok: true; value: unknown } | { ok: false } {
    try {
        return { ok: true, value: JSON.parse(readFileSync(file, "utf8")) as unknown };
    } catch (err) {
        issues.push({ rule: "content-schema", message: `not JSON: ${(err as Error).message}`, at: label });
        return { ok: false };
    }
}

/** The .json files of a world/ subdirectory, sorted, as {id, file}. */
function listDefs(dir: string): Array<{ id: string; file: string }> {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.endsWith(".json"))
        .map((d) => ({ id: d.name.slice(0, -5), file: path.join(dir, d.name) }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Read the files of a world/ directory (labels are "world/<relative path>"). */
export function readWorldFiles(worldDir: string): { files: WorldFiles; issues: ContentIssue[] } {
    const issues: ContentIssue[] = [];
    const files: WorldFiles = {};
    if (!existsSync(worldDir)) return { files, issues };
    const one = (name: string): { label: string; value: unknown } | undefined => {
        const file = path.join(worldDir, name);
        if (!existsSync(file)) return undefined;
        const label = `world/${name}`;
        const r = readJson(file, label, issues);
        return r.ok ? { label, value: r.value } : undefined;
    };
    const many = (sub: string) =>
        listDefs(path.join(worldDir, sub)).flatMap(({ id, file }) => {
            const label = `world/${sub}/${id}.json`;
            const r = readJson(file, label, issues);
            return r.ok ? [{ label, id, value: r.value }] : [];
        });
    files.world = one("world.json");
    files.vars = one("vars.json");
    files.lock = one("ids.lock.json");
    files.items = many("items");
    files.npcs = many("npcs");
    files.quests = many("quests");
    files.dialogue = many("dialogue");
    return { files, issues };
}

/** Load world/ from disk. An absent directory is format 1: an empty world, no issues. */
export function loadWorld(worldDir: string): { world: World; issues: ContentIssue[] } {
    const read = readWorldFiles(worldDir);
    const parsed = parseWorld(read.files, contentSchema());
    return { world: parsed.world, issues: [...read.issues, ...parsed.issues] };
}

/** Load rooms/<slug>/content.json. Absent: null, no issues (a room without behaviour). */
export function loadRoomContent(roomsDir: string, slug: string): { content: RoomContent | null; issues: ContentIssue[]; exists: boolean } {
    const file = contentFile(roomsDir, slug);
    if (!existsSync(file)) return { content: null, issues: [], exists: false };
    const label = `rooms/${slug}/content.json`;
    const issues: ContentIssue[] = [];
    const r = readJson(file, label, issues);
    if (!r.ok) return { content: null, issues, exists: true };
    return { ...parseRoomContent(slug, r.value, contentSchema(), label), exists: true };
}


/** world/tests/*.transcript.json (conformance transcripts, spec §8.4), sorted by name. Absent directory: none. */
export function loadTranscripts(worldDir: string): { transcripts: Array<{ label: string; transcript: Transcript }>; issues: ContentIssue[] } {
    const dir = path.join(worldDir, "tests");
    const issues: ContentIssue[] = [];
    const files = listDefs(dir)
        .filter((d) => d.id.endsWith(".transcript"))
        .flatMap(({ id, file }) => {
            const label = `world/tests/${id}.json`;
            const r = readJson(file, label, issues);
            return r.ok ? [{ label, value: r.value }] : [];
        });
    const parsed = parseTranscripts(files, contentSchema());
    return { transcripts: parsed.transcripts, issues: [...issues, ...parsed.issues] };
}
