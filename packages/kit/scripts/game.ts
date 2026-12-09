// The game build-pack bundles and packs: build-pack [--game <dir>] [--out <dir>]; without --game, RUNIC_GAME
// (tools/game.mjs).
import fs from "node:fs";
import path from "node:path";
import {
  gameData,
  gameDir,
  gameOut,
  readManifest,
  type GameManifest,
} from "../../../tools/game.mjs";

export const REPO = path.resolve(import.meta.dirname, "../../..");

export interface Game {
  dir: string;
  manifest: GameManifest;
  out: string;
  data: string;
}

export function loadGame(argv = process.argv): Game {
  const arg = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const given = arg("--game");
  const dir = given ? path.resolve(given) : gameDir(REPO);
  const file = path.join(dir, "game.json");
  if (!fs.existsSync(file)) throw new Error(`no game.json in ${dir}`);
  const manifest = readManifest(dir);
  for (const key of ["name", "entry"] as const)
    if (typeof manifest[key] !== "string")
      throw new Error(`${file}: "${key}" must be a string`);
  const out = arg("--out");
  return {
    dir,
    manifest,
    out: out ? path.resolve(out) : gameOut(dir, manifest),
    data: gameData(dir, manifest),
  };
}
