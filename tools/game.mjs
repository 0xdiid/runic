// A game: a directory with a game.json (its fields are typed in game.d.mts). RUNIC_GAME names the one to run, a
// directory relative to the repository, default games/hello.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeDataRoot, runtimeCacheRoot } from "./runtime-paths.mjs";

export function gameDir(root, env = process.env) {
  return path.resolve(root, env.RUNIC_GAME || "games/hello");
}

// RUNIC_CACHE_BASE overrides `cache.base`: another base cache name, or `none` to build standalone.
export function readManifest(dir, env = process.env) {
  const game = JSON.parse(fs.readFileSync(path.join(dir, "game.json"), "utf8"));
  const base = env.RUNIC_CACHE_BASE;
  if (base && game.cache?.source) game.cache.base = base === "none" ? undefined : base;
  return game;
}

export function readGame(root, env = process.env) {
  const dir = gameDir(root, env);
  return { dir, game: readManifest(dir, env) };
}

/** Every directory under <root>/games with a game.json, sorted. */
export function gameDirs(root) {
  const games = path.join(root, "games");
  if (!fs.existsSync(games)) return [];
  return fs.readdirSync(games, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && fs.existsSync(path.join(games, e.name, "game.json")))
    .map((e) => path.join(games, e.name))
    .sort();
}

export const gameOut = (dir, game) => path.join(dir, game.out ?? "dist");
export const gameData = (dir, game) => path.join(dir, game.data ?? "data");
export const gamePack = (dir, game) => path.join(gameOut(dir, game), "pack.js");
/** The token art folder (`deploy.site`/`deploy.art`), if the game has one. */
export const gameArt = (dir, game) => (game.deploy?.site && game.deploy.art ? path.join(dir, game.deploy.site, game.deploy.art) : undefined);
/** The authored cache's source folder (`cache.source`), if the game has one. */
export const gameCacheSource = (dir, game) => (game.cache?.source ? path.resolve(dir, game.cache.source) : undefined);

/** A game with an authored cache (`cache.source`) is built by ensure-cache into <data dir>/caches/<game>; others use caches/. */
export function gameCacheRoot(root, game) {
  if (!game.cache?.source) return runtimeCacheRoot(root);
  return path.join(runtimeDataRoot(root), "caches", game.name);
}

/** The server binary: a game whose engine crate builds `kit-server-<name>` (`<game>/engine/src/bin`) runs it, others `kit-server`. */
export function gameServer(dir, game) {
  const bin = `kit-server-${game.name}`;
  if (!fs.existsSync(path.join(dir, "engine", "src", "bin", `${bin}.rs`))) return { bin: "kit-server", cargo: ["-p", "kit-server"] };
  return { bin, cargo: ["--manifest-path", path.join(dir, "engine", "Cargo.toml"), "--bin", bin] };
}

/** How to run the game's server: the built binary KIT_SERVER_BIN names (production), else cargo in the checkout. */
export function gameServerCommand(dir, game, { bin = process.env.KIT_SERVER_BIN, quiet = false } = {}) {
  if (bin) return { cmd: bin, pre: [] };
  return { cmd: "cargo", pre: ["run", ...(quiet ? ["--quiet"] : []), "--release", ...gameServer(dir, game).cargo, "--"] };
}

// For deploy/build.sh, one per line for the game RUNIC_GAME names:
//   node tools/game.mjs server-cargo   the cargo arguments that build its server
//   node tools/game.mjs deploy-build   its game.json `deploy.build` scripts
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { dir, game } = readGame(fileURLToPath(new URL("../", import.meta.url)));
  const lines = {
    "server-cargo": () => gameServer(dir, game).cargo,
    "deploy-build": () => (game.deploy?.build ?? []).map((script) => path.join(dir, script)),
  }[process.argv[2]];
  if (!lines) throw new Error("usage: node tools/game.mjs server-cargo|deploy-build");
  console.log(lines().join("\n"));
}
