// The scene a running world shows, read from a game's authored cache (`cache/maps/*.json` and the rest of
// `cache/`), and the loc edits that turn one scene into another. Always diff against the scene the world booted
// with, never against the previous edit: a late connection must receive the complete current scene.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { gameCacheSource, readManifest } from "../../../tools/game.mjs";
import { locSlot } from "./room-model.ts";

export type SceneLoc = { id: number; x: number; y: number; level: number; shape: number; rotation: number };
export type Scene = { assets: string; terrain: string; environment: string; locs: SceneLoc[] };
/** A loc replacement carries both sides so the engine updates collision and unmounts cleanly. */
export type SceneChange = { key: string; x: number; y: number; level: number; id: number; shape: number; rotation: number; replaces: number; oldShape: number; oldRotation: number };
export type ScenePlan = { kind: "rebuild"; reasons: string[] } | { kind: "live"; changes: SceneChange[] };

function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object")
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
    return value;
}
const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const slot = (loc: SceneLoc): string => locSlot(loc.x, loc.y, loc.level, loc.shape);

/** The scene the game directory's cache describes; reads only. */
export function previewScene(gameDir: string): Scene {
    const game = readManifest(gameDir);
    const cache = gameCacheSource(gameDir, game);
    if (!cache) throw Error(`${gameDir}/game.json has no cache.source`);
    const assets: Array<[string, string]> = [];
    const visit = (dir: string, relative = ""): void => {
        for (const name of fs.readdirSync(dir).sort()) {
            const file = path.join(dir, name), key = relative + name;
            const stat = fs.lstatSync(file);
            if (stat.isSymbolicLink()) throw Error(`Preview cache contains a symbolic link: ${key}`);
            if (key === "maps" || key === "cache.json") continue;
            if (stat.isDirectory()) visit(file, key + "/");
            else if (stat.isFile()) assets.push([key, createHash("sha256").update(fs.readFileSync(file)).digest("hex")]);
        }
    };
    visit(cache);
    const terrain: Array<[string, unknown]> = [], locs: SceneLoc[] = [];
    for (const file of fs.readdirSync(path.join(cache, "maps")).sort()) {
        if (!/^\d+_\d+\.json$/.test(file)) continue;
        const { locs: placements = [], ...map } = JSON.parse(fs.readFileSync(path.join(cache, "maps", file), "utf8")) as { x: number; y: number; locs?: SceneLoc[] };
        if (!Number.isInteger(map.x) || !Number.isInteger(map.y)) throw Error(`Invalid map coordinates: ${file}`);
        terrain.push([file, map]);
        for (const p of placements) {
            if (![p.id, p.x, p.y, p.level, p.shape, p.rotation].every(Number.isInteger)
                || p.id <= 0 || p.x < 0 || p.x >= 64 || p.y < 0 || p.y >= 64
                || p.level < 0 || p.level > 3 || p.shape < 0 || p.shape > 22 || p.rotation < 0 || p.rotation > 3)
                throw Error(`Invalid preview placement in ${file}`);
            locs.push({ id: p.id, x: map.x * 64 + p.x, y: map.y * 64 + p.y, level: p.level, shape: p.shape, rotation: p.rotation });
        }
    }
    return { assets: digest(assets), terrain: digest(terrain), environment: digest({ environments: game.client?.environments ?? [], fx: game.client?.fx ?? null }), locs };
}

/** The loc edits from `baseline` to `desired`, or why the world must restart instead. */
export function planPreviewScene(baseline: Scene, desired: Scene): ScenePlan {
    const reasons = (["assets", "terrain", "environment"] as const).filter((key) => baseline[key] !== desired[key]);
    if (reasons.length) return { kind: "rebuild", reasons };
    const index = (locs: SceneLoc[]): Map<string, SceneLoc[]> => {
        const result = new Map<string, SceneLoc[]>();
        for (const loc of locs) result.set(slot(loc), [...(result.get(slot(loc)) ?? []), loc]);
        return result;
    };
    const before = index(baseline.locs), after = index(desired.locs);
    const changes: SceneChange[] = [];
    for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
        const oldEntries = before.get(key) ?? [], nextEntries = after.get(key) ?? [];
        // Unedited overlapping scenery is harmless; a changed overlapping slot cannot be addressed by the protocol.
        if (digest(oldEntries) === digest(nextEntries)) continue;
        if (oldEntries.length > 1 || nextEntries.length > 1) return { kind: "rebuild", reasons: ["overlapping scene layers"] };
        const old: SceneLoc | undefined = oldEntries[0], next: SceneLoc | undefined = nextEntries[0];
        if (old && next && old.id === next.id && old.shape === next.shape && old.rotation === next.rotation) continue;
        const at = (next ?? old)!;
        changes.push({
            key, x: at.x, y: at.y, level: at.level,
            id: next?.id ?? 0, shape: next?.shape ?? old!.shape, rotation: next?.rotation ?? old!.rotation,
            replaces: old?.id ?? 0, oldShape: old?.shape ?? next!.shape, oldRotation: old?.rotation ?? next!.rotation,
        });
    }
    return { kind: "live", changes };
}
