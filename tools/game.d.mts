/** A data file: a path under `data`, or `{ from, compact }` to re-serialize JSON without whitespace. */
export type GameFile = string | { from: string; compact?: boolean };

/** game.json. */
export interface GameManifest {
  /** Game id, written into the pack manifest. */
  name: string;
  /** Display name. */
  title?: string;
  /** Bundle entry, relative to the game directory. */
  entry: string;
  /** tsconfig that typechecks the entry's closure (default: the game directory's). */
  tsconfig?: string;
  /** Output directory (default `dist`). */
  out?: string;
  /** Data root for `engine` and `files` (default `data`). */
  data?: string;
  /** Source roots the bundle may read besides the game directory and the framework packages. */
  roots?: string[];
  /** EngineProviders sections the game registers; build-pack fails when one is missing. */
  engineProviders?: string[];
  /**
   * How players sign in besides guest play: `password` (a name and password), `wallet` (a browser wallet), or both.
   * `["password"]` when absent (docs/SIGN-IN.md).
   */
  signIn?: ("password" | "wallet")[];
  /** The engine ruleset kit-server boots (`default`, or one a game's engine crate registers). */
  ruleset?: string;
  /** The cache the client and server read; `source` is an authored cache built over `base` (docs/CACHE-AUTHORING.md). */
  cache?: { name: string; game: string; source?: string; base?: string };
  /** Gamemode used for an id `gamemodes` does not list. */
  defaultGamemode?: string;
  /** Gamemode id to its layers, bottom first; the entry registers them with `registerGamemode`. */
  gamemodes?: Record<string, string[]>;
  /** The engine's world tables, as kit-sim's replay::content_of reads them; absent ones are empty. */
  engine?: Partial<Record<"rules" | "npcSpawns" | "npcSpawnTypes" | "npcTypes" | "items" | "dropTables" | "dropRules", string>>;
  /** Files content reads with data.packFile, by name. */
  files?: Record<string, GameFile>;
  /** What the client reads (apps/client/tooling/vite-plugins.mjs). */
  client?: Record<string, any>;
  /** The game's own authoring modules, paths under the game directory (apps/studio/service/src/game.ts). */
  studio?: {
    objects?: string;
    generated?: string;
    floors?: string;
    styles?: string;
    assets?: string;
    preview?: string;
    service?: string;
    ui?: string;
  };
  /**
   * Production (deploy/): `build` scripts run after the pack is built, `site` the landing page folder, `art` the
   * token art folder under it (`<item>.png` and `.glb`, served at `/<art>/` to marketplaces).
   */
  deploy?: { build?: string[]; site?: string; art?: string };
}

export function gameDir(root: string, env?: NodeJS.ProcessEnv): string;
export function readManifest(dir: string, env?: NodeJS.ProcessEnv): GameManifest;
export function readGame(root: string, env?: NodeJS.ProcessEnv): { dir: string; game: GameManifest };
export function gameDirs(root: string): string[];
export function gameOut(dir: string, game: GameManifest): string;
export function gameData(dir: string, game: GameManifest): string;
export function gamePack(dir: string, game: GameManifest): string;
export function gameArt(dir: string, game: GameManifest): string | undefined;
export function gameCacheSource(dir: string, game: GameManifest): string | undefined;
export function gameCacheRoot(root: string, game: GameManifest): string;
export function gameServer(dir: string, game: GameManifest): { bin: string; cargo: string[] };
/** `quiet` keeps cargo's build progress off stderr; `bin` defaults to KIT_SERVER_BIN. */
export function gameServerCommand(dir: string, game: GameManifest, options?: { bin?: string; quiet?: boolean }): { cmd: string; pre: string[] };
