// What a game adds to the library, declared in its game.json `studio` block (paths under the game directory):
//   objects    a module whose default export returns its hand-made library objects
//   generated  its generated object specs (objects/dsl.ts, written by the studio's AI)
//   order      a JSON array of every key from objects and generated: their loc id order, append-only
//   floors     a module whose default export is its floor types, appended after the framework's (floors.ts)
//   styles     its style pack directory (styles.ts)
// The game's objects follow every framework object, in `order`, so their loc ids follow the framework's.
// Kept apart from library.ts, which the studio re-imports to reload, so a registration survives the reload.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { readManifest } from "../../../../tools/game.mjs";
import { useGameFloors, type FloorType } from "../floors.ts";
import type { LibraryObject } from "./library.ts";

type Decl = { objects?: string; generated?: string; order?: string; floors?: string; styles?: string };

let game: { dir: string; objects: () => LibraryObject[]; generated: string | null; order: string | null; styles: string | null } | null = null;

/** The directory of the game whose library is registered, if any. */
export const libraryGameDir = (): string | null => game?.dir ?? null;
export const gameObjects = (): LibraryObject[] => game?.objects() ?? [];
export const gameGeneratedDir = (): string | null => game?.generated ?? null;
export const gameStylesDir = (): string | null => game?.styles ?? null;
export const gameOrderFile = (): string | null => game?.order ?? null;

/** The game's objects (hand-made and generated) in its order file's order; throws when the two disagree. */
export function inGameOrder(objects: LibraryObject[]): LibraryObject[] {
    if (!objects.length) return [];
    if (!game?.order) throw new Error(`${game?.dir ?? "the game"}: game.json studio.order must list its object keys in loc id order`);
    const order = JSON.parse(readFileSync(game.order, "utf8")) as string[];
    const byKey = new Map(objects.map((o) => [o.key, o]));
    const problems = [
        ...objects.filter((o) => !order.includes(o.key)).map((o) => `${o.key} is not listed (append it)`),
        ...order.filter((k) => !byKey.has(k)).map((k) => `${k} has no object`),
        ...order.filter((k, i) => order.indexOf(k) !== i).map((k) => `${k} is listed twice`),
    ];
    if (problems.length) throw new Error(`${game.order}: ${problems.join("; ")}`);
    return order.map((k) => byKey.get(k)!);
}

/** Registers what the game in `gameDir` declares; a directory without a game.json adds nothing. */
export async function loadGameLibrary(gameDir: string): Promise<void> {
    if (!existsSync(path.join(gameDir, "game.json"))) return;
    const decl: Decl = readManifest(gameDir).studio ?? {};
    const load = async <T>(rel: string): Promise<T> => ((await import(pathToFileURL(path.join(gameDir, rel)).href)) as { default: T }).default;
    const at = (rel: string | undefined): string | null => (rel ? path.join(gameDir, rel) : null);
    useGameFloors(decl.floors ? await load<Record<string, FloorType>>(decl.floors) : {});
    game = { dir: gameDir, objects: decl.objects ? await load<() => LibraryObject[]>(decl.objects) : () => [], generated: at(decl.generated), order: at(decl.order), styles: at(decl.styles) };
}
