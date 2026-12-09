// Gamemode layers: a game's game.json maps each gamemode id to the layers it stacks, bottom
// first (`"leagues-v": ["vanilla", "leagues-v"]`); the pack entry names a function per layer.
import type { Kit } from "./runtime";

/** Registers one layer's content; gets what the layer below returned and returns its own. */
export type GamemodeLayer = (kit: Kit, below: never) => unknown;

/** The `defaultGamemode` and `gamemodes` fields of game.json. */
export interface GamemodeTable {
  readonly defaultGamemode?: string;
  readonly gamemodes?: { readonly [id: string]: readonly string[] };
}

/** Registers the world's gamemode (an unlisted id gets the default) and returns its layer names. */
export function registerGamemode(kit: Kit, game: GamemodeTable, layers: { readonly [name: string]: GamemodeLayer }): readonly string[] {
  const id = kit.host.world.gamemodeId();
  const table = game.gamemodes ?? {};
  const stack = table[id] ?? table[game.defaultGamemode ?? ""] ?? [];
  let below: unknown;
  for (const name of stack) {
    const layer = layers[name];
    if (!layer) throw new Error(`gamemode ${id}: the pack has no layer "${name}"`);
    below = layer(kit, below as never);
  }
  return stack;
}
