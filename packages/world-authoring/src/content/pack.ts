// The world pack (behaviour spec §4.6): world/ as one canonical JSON document, named by its hash
// (`world-<12 hex>`), served next to the cache and recorded in the manifest of every room bundle that has a
// content.json (`manifest.content = {sha256, worldPack}`, open decision 6, accepted for B1). B1 packs the whole of
// world/ (manifest, every definition, vars and the ids lock) rather than only what the built rooms reference: a
// superset, so every room of one build names the same pack (see the B1 notes in the spec).

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { contentFile, loadWorld, worldDirFor, canonicalJson } from "./load.ts";
import type { World } from "./types.ts";

export type WorldPack = { name: string; sha256: string; json: string };

/** The canonical pack of a loaded world (format 2 only: a world without world.json has no pack). */
export function worldPack(world: World): WorldPack | null {
    if (!world.manifest) return null;
    const obj = <T>(m: Map<string, T>) => Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1)));
    const json = canonicalJson({
        format: 2,
        world: world.manifest,
        items: obj(world.items),
        npcs: obj(world.npcs),
        quests: obj(world.quests),
        dialogue: obj(world.dialogue),
        vars: obj(world.vars),
        lock: world.lock,
    });
    const sha256 = createHash("sha256").update(json).digest("hex");
    return { name: `world-${sha256.slice(0, 12)}`, sha256, json };
}

/** What build-room adds for a room with a content.json: its bytes as written, and the world pack. Else undefined. */
export function bundleContent(roomsDir: string, slug: string, worldDir = worldDirFor(roomsDir)): { json: Uint8Array; pack: WorldPack } | undefined {
    const file = contentFile(roomsDir, slug);
    if (!existsSync(file)) return undefined;
    const { world, issues } = loadWorld(worldDir);
    const pack = worldPack(world);
    if (issues.length || !pack) throw new Error(`${slug}: content.json needs a valid world/ to bundle (run check)`);
    return { json: new Uint8Array(readFileSync(file)), pack };
}
