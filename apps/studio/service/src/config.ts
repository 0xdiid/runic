// Configuration from the environment"), read once at startup.

import path from "node:path";
import { fileURLToPath } from "node:url";

import { gameDir } from "../../../../tools/game.mjs";

export type Config = {
  host: string;
  port: number;
  root: string;
  /** the game the studio edits (RUNIC_GAME): everything game-specific is under it or declared in its game.json */
  gameDir: string;
  roomsDir: string;
  /** browser origins of the game client that may call the service with a bearer token */
  gameOrigins: string[];
  /** hosts a wallet sign-in message may be signed for: the studio's own and the game origins' */
  signInHosts: string[];
  /** the running game's public URL (character metadata on the Chain page); null: not shown */
  gameUrl: string | null;
  adminsFile: string;
  /** the chain the game's characters are on (RUNIC_CLIENT_CHAIN_ID, as the client reads it): sign-in messages name it */
  chainId: number;
  noAuth: boolean;
  sessionHours: number;
  commitIdleMs: number;
  /** build/dev/builder: the live-world state files */
  devDir: string;
  ai: { dir: string; checkout: string | undefined; fakeMs: number };
};

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const num = (v: string | undefined, d: number): number =>
  v === undefined || v === "" ? d : Number(v);

const local = (port: string | number): string[] =>
  ["localhost", "127.0.0.1"].map((host) => `${host}:${port}`);

/** The service's port; Vite's dev proxy reads the same key. */
export const apiPort = (env: NodeJS.ProcessEnv = process.env): number =>
  num(env.BUILDER_PORT, 3181);

/** RUNIC_GAME, which the studio requires: the default game (tools/game.mjs) declares nothing to edit. */
export function gameDirOf(
  env: NodeJS.ProcessEnv = process.env,
  root = path.resolve(env.BUILDER_ROOT ?? REPO_ROOT),
): string {
  if (!env.RUNIC_GAME)
    throw new Error(
      "RUNIC_GAME is not set: the studio needs the game it edits",
    );
  return gameDir(root, env);
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = process.argv.slice(2),
): Config {
  const root = path.resolve(env.BUILDER_ROOT ?? REPO_ROOT);
  const gameDir = gameDirOf(env, root);
  const roomsDir = path.join(gameDir, "rooms");
  // default: the local client on RUNIC_CLIENT_PORT, else on its own default port (apps/client vite.config.mjs)
  const gameOrigins = (
    env.BUILDER_GAME_ORIGINS ??
    local(env.RUNIC_CLIENT_PORT || 3000)
      .map((host) => `http://${host}`)
      .join(",")
  )
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  return {
    host: env.BUILDER_HOST ?? "127.0.0.1",
    port: apiPort(env),
    root,
    gameDir,
    roomsDir,
    gameOrigins,
    // the studio's public host (ADMIN_DOMAIN), else the local Vite server (vite.config.ts)
    signInHosts: [
      ...(env.ADMIN_DOMAIN
        ? [env.ADMIN_DOMAIN.trim()]
        : local(env.BUILDER_UI_PORT || 3180)),
      ...gameOrigins.map((o) => new URL(o).host),
    ].map((h) => h.toLowerCase()),
    gameUrl: env.BUILDER_GAME_URL || null,
    adminsFile: env.BUILDER_ADMINS ?? path.join(roomsDir, "admins.json"),
    chainId: Number(env.RUNIC_CLIENT_CHAIN_ID || 84532),
    noAuth: env.BUILDER_NO_AUTH === "1" || argv.includes("--no-auth"),
    sessionHours: num(env.BUILDER_SESSION_HOURS, 24),
    commitIdleMs: num(env.BUILDER_COMMIT_IDLE_MS, 5_000),
    devDir: path.resolve(
      env.BUILDER_DEV_DIR ?? path.join(root, "build/dev/builder"),
    ),
    ai: {
      dir: path.resolve(env.BUILDER_AI_DIR ?? path.join(root, "build/dev/ai")),
      checkout: env.BUILDER_AI_CHECKOUT
        ? path.resolve(env.BUILDER_AI_CHECKOUT)
        : undefined,
      fakeMs: Number(env.BUILDER_AI_FAKE_MS) || 0,
    },
  };
}
