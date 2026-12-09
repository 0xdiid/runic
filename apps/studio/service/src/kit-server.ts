// What the studio and the games' preview tools know about kit-server from outside it: the events
// it prints, where a world's files live and the save conventions the admin dashboard reads. Each one is owned by
// engine/kit-server or engine/kit-sim (named per constant).

import path from "node:path";

/** kit-protocol wire.rs `OperatorAction` on an account (or `announce`, to everyone), as `kit-server operator ... actions <json>` takes them. */
export type OperatorAction =
  | { kind: "mute" | "ban"; target: string; ticks: number }
  | { kind: "unmute" | "kick"; target: string }
  | { kind: "restore_item"; target: string; item: number; quantity: number }
  | { kind: "rollback"; target: string; tick: number }
  | { kind: "rename"; target: string; name: string }
  | { kind: "announce"; text: string };

/** The head of a `kit-server operator` command line for a world; `--as` names the operator in its journal, short and plain. */
export function operatorHead(world: string, db: string, by: string): string[] {
  const as = by.replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 12) || "studio";
  return ["--gamemode", world, "--db", db, "--as", as];
}

/** kit-server lib.rs `event`: one JSON line on stdout per event a tool may wait for. */
export type KitServerEvent =
  | { event: "listening"; addr: string }
  | { event: "upgraded"; pack: string; tick: number }
  | { event: "upgrade_refused"; pack: string; error: string };

/** The event a line of kit-server output carries, if any. */
export function kitServerEvent(line: string): KitServerEvent | null {
  if (!line.startsWith("{")) return null;
  try {
    const e = JSON.parse(line) as KitServerEvent;
    return typeof e.event === "string" ? e : null;
  } catch {
    return null;
  }
}

/** kit-server's default database for a gamemode, under its data root, with status.json beside it. */
export const worldsDir = (dataRoot: string): string =>
  path.join(dataRoot, "gamemodes");
export const worldDb = (dataRoot: string, world: string): string =>
  path.join(worldsDir(dataRoot), world, "game.sqlite");

/** kit-sim world.rs: a signed-in account's save key (`player_states.account_name`), `#<accounts.id>`. */
export const accountKey = (id: number): string => `#${id}`;
/** The same key as SQL over `accounts a`. */
export const ACCOUNT_KEY_SQL = "'#' || a.id";
/** kit-sim operator.rs: the save props holding the tick a mute or ban ends; u64::MAX means until lifted. */
export const MUTED_UNTIL = "operator.mutedUntil";
export const BANNED_UNTIL = "operator.bannedUntil";
