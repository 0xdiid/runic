// A game's content data for the whole world, as the engine's Rules read it (the shape kit-sim's
// replay::content_of takes): fresh-player rules, every NPC spawn, NPC types, item rules, drop
// tables, and the data files content reads with data.packFile. game.json names the tables and
// files; its SHA-256 goes in the manifest beside the bundle's. pack.ts runs it after the bundle,
// with the entry's declarations. Static ground spawns are not here: the pack registers them.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DIRECTION_TO_ORIENTATION } from "../src/Direction";
import { type Game, REPO } from "./game";

type Spawn = { id: number; x: number; y: number; level?: number; direction?: number; wanderRadius?: number };

/** Writes pack-data.json from the game's data and `outputs` (pack data files by name); returns its hash. */
export function packData(game: Game, outputs: Record<string, string>): string {
  const { data: DATA, out: OUT, manifest: g } = game;
  const read = (file: string) => fs.readFileSync(path.resolve(DATA, file), "utf8");
  const table = <T>(key: keyof NonNullable<typeof g.engine>, empty: T): T => {
    const file = g.engine?.[key];
    return file ? JSON.parse(read(file)) : empty;
  };

  const files: Record<string, string> = { ...outputs };
  for (const [name, src] of Object.entries(g.files ?? {})) {
    if (typeof src === "string") files[name] = read(src);
    else files[name] = src.compact ? JSON.stringify(JSON.parse(read(src.from))) : read(src.from);
  }

  // Every spawn, ids from 1 in file order; the rest of the entry comes from its type.
  const spawnTypes: Record<number, { rot: number; size: number } & Record<string, unknown>> = table("npcSpawnTypes", {});
  const npcs = table<Spawn[]>("npcSpawns", []).map((s, i) => {
    const type = spawnTypes[s.id];
    if (!type) throw new Error(`${g.engine?.npcSpawns}: type ${s.id} at ${s.x},${s.y} has no entry in ${g.engine?.npcSpawnTypes}`);
    return {
      ...type,
      id: i + 1,
      typeId: s.id,
      x: s.x,
      y: s.y,
      level: s.level ?? 0,
      rot: s.direction === undefined ? type.rot : (DIRECTION_TO_ORIENTATION[s.direction & 7] ?? 0),
      wanderRadius: Math.max(0, s.wanderRadius ?? 5),
    };
  });

  const items = table("items", {});
  const data = {
    rules: { ...table("rules", {}), maxNpcSize: Math.max(1, ...npcs.map((n) => n.size)) },
    npcs,
    npcTypes: table("npcTypes", {}),
    npcSpawnTypes: spawnTypes,
    items,
    dropTables: table("dropTables", {}),
    dropRules: table("dropRules", {}),
    files,
  };

  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
        : v;
  const text = JSON.stringify(sorted(data)) + "\n";
  const dataHash = createHash("sha256").update(text).digest("hex");

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "pack-data.json"), text);
  console.log(
    `${path.relative(REPO, OUT)}/pack-data.json ${Buffer.byteLength(text)} bytes, ${dataHash}: ` +
      `${npcs.length} npcs, ${Object.keys(data.npcTypes).length} npc types, ${Object.keys(items).length} items, ` +
      `${Object.keys(data.dropTables).length} drop tables, ${Object.keys(files).length} files`,
  );
  const defaulted = engineDefaulted(data.rules);
  if (defaulted.length) console.log(`rules left at the engine's defaults: ${defaulted.join(", ")}`);
  return dataHash;
}

// Rules blocks the engine fills with its own defaults when a game leaves them out.
const ENGINE_DEFAULTED = ["playerSync", "npcSync", "movement", "tickMs", "appearanceSchema"];

export function engineDefaulted(rules: Record<string, unknown>): string[] {
  return ENGINE_DEFAULTED.filter((block) => rules[block] === undefined);
}
