// The live game world behind the studio. The running kit-server shows the cache it booted with; what the
// studio changes after that reaches it as `kit-server operator loc` records (journaled, shown to everyone
// in the room through the engine's temporary locs, dropped again at the next boot, whose cache carries
// them). Two paths feed it:
//
// - **edit**: one in-world building step (place, rotate, remove) is written into the room's `room.json`
//   through the RoomStore (last-writer-wins, schema check, commit batching) and into its approved
//   `published.json`, since the world shows it at once; in the same request, the locs that changed are
//   queued for the world.
// - **publish**: the game's asset build (game.json `studio.assets`) rebuilds the cache and pack data from every
//   room, the pack is rebuilt and a pack upgrade queued, and the cache diff against what the world booted
//   with is queued as loc edits.
//
// `<devDir>/live/<world>.json` keeps the boot cache's scene, its objects' loc ids and the overlays sent since,
// keyed by the server's boot time (status.json `bootMs`): a new boot starts from the cache on disk again. Edits
// and a publish's queueing take turns on it, so none saves over another's overlays.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { libraryWith } from "../../../../packages/world-authoring/src/extra.ts";
import {
  footprintTiles,
  objectsCatalogFile,
  resolvePlacements,
  type Library,
} from "../../../../packages/world-authoring/src/room.ts";
import { locSlot } from "../../../../packages/world-authoring/src/room-model.ts";
import {
  planPreviewScene,
  previewScene,
  type Scene,
  type SceneLoc,
} from "../../../../packages/world-authoring/src/scene.ts";
import { HttpError, type EditRequest, type Line, type PublishResult, type RoomBounds } from "../../src/api-types.ts";
import type { Room } from "../../src/model/room.ts";
import type { Operator } from "./admin.ts";
import { operatorHead } from "./kit-server.ts";
import { GameCatalog } from "./catalog.ts";
import type { Logger } from "./log.ts";
import type { Editor, RoomStore } from "./rooms.ts";

/** kit-protocol wire.rs `OperatorAction` `loc` and `loc_clear`, as `kit-server operator ... actions <json>` takes them. */
export type LocEdit = {
  kind: "loc";
  x: number;
  y: number;
  level: number;
  old_id: number;
  old_shape: number;
  old_rotation: number;
  new_id: number;
  new_shape: number;
  new_rotation: number;
};
export type LocClear = {
  kind: "loc_clear";
  x: number;
  y: number;
  level: number;
  old_id: number;
  old_shape: number;
};
export type LocAction = LocEdit | LocClear;
export type LiveState = {
  bootMs: number | null;
  base: Scene;
  /** the boot cache's `objects.json`: an object's own loc first, then any placement variants of it */
  objects: Array<{ id: number; key: string }>;
  overlays: Record<string, LocEdit>;
};

const sameLoc = (a: SceneLoc | null, b: SceneLoc | null) =>
  (!a && !b) ||
  (!!a &&
    !!b &&
    a.id === b.id &&
    a.shape === b.shape &&
    a.rotation === b.rotation);

/** What the world shows at a slot: the overlay sent since boot, else the boot cache's loc. */
export function shownAt(
  state: LiveState,
  slot: string,
  base: SceneLoc | null,
): SceneLoc | null {
  const o = state.overlays[slot];
  if (!o) return base;
  return o.new_id
    ? {
        id: o.new_id,
        x: o.x,
        y: o.y,
        level: o.level,
        shape: o.new_shape,
        rotation: o.new_rotation,
      }
    : null;
}

/**
 * The console records that take a slot from what it shows to `next`, and the overlay to remember. An
 * overlay is keyed by the boot cache's loc (or 0 and the new shape on empty ground), so a shape change
 * on empty ground clears the old key first; `next` equal to the cache clears the overlay instead.
 */
export function actionsFor(
  state: LiveState,
  slot: string,
  base: SceneLoc | null,
  next: SceneLoc | null,
  at: { x: number; y: number; level: number },
): LocAction[] {
  if (sameLoc(shownAt(state, slot, base), next)) return [];
  const out: LocAction[] = [];
  const previous = state.overlays[slot];
  if (sameLoc(base, next)) {
    if (previous)
      out.push({
        kind: "loc_clear",
        ...at,
        old_id: previous.old_id,
        old_shape: previous.old_shape,
      });
    delete state.overlays[slot];
    return out;
  }
  const old_id = base?.id ?? 0;
  const old_shape = base?.shape ?? next?.shape ?? 10;
  const old_rotation = base?.rotation ?? next?.rotation ?? 0;
  if (
    previous &&
    (previous.old_id !== old_id || previous.old_shape !== old_shape)
  )
    out.push({
      kind: "loc_clear",
      ...at,
      old_id: previous.old_id,
      old_shape: previous.old_shape,
    });
  const edit: LocEdit = {
    kind: "loc",
    ...at,
    old_id,
    old_shape,
    old_rotation,
    new_id: next?.id ?? 0,
    new_shape: next?.shape ?? old_shape,
    new_rotation: next?.rotation ?? old_rotation,
  };
  out.push(edit);
  state.overlays[slot] = edit;
  return out;
}

export type LocIdOf = (key: string, loc: Omit<SceneLoc, "id">) => number | null;

/** The room's locs in world tiles; `idOf` names each one's loc id, null for an object the world cannot show. */
export function roomLocs(
  room: Room,
  origin: { x: number; y: number },
  lib: Library,
  idOf: LocIdOf,
): SceneLoc[] {
  const out: SceneLoc[] = [];
  for (const p of resolvePlacements(room, lib)) {
    if (!p.lib) continue;
    const loc = {
      x: origin.x + p.x,
      y: origin.y + p.y,
      level: 0,
      shape: p.shape,
      rotation: p.rot,
    };
    const id = idOf(p.object, loc);
    if (id !== null) out.push({ id, ...loc });
  }
  return out;
}

/**
 * Loc ids from the cache the world booted: what the world shows at the slot when it is the same object (a
 * placement with its own walkability is its own loc in the game's build), else the object's own loc.
 */
export function bootLocIds(state: LiveState): LocIdOf {
  const keyOf = new Map(state.objects.map((o) => [o.id, o.key]));
  const own = new Map<string, number>();
  for (const o of state.objects) if (!own.has(o.key)) own.set(o.key, o.id);
  const base = new Map(
    state.base.locs.map((l) => [locSlot(l.x, l.y, l.level, l.shape), l]),
  );
  return (key, loc) => {
    const slot = locSlot(loc.x, loc.y, loc.level, loc.shape);
    const shown = shownAt(state, slot, base.get(slot) ?? null);
    return shown && keyOf.get(shown.id) === key
      ? shown.id
      : (own.get(key) ?? null);
  };
}

export type Runner = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv },
  onLine: (l: Line) => void,
) => Promise<void>;

/** Runs a command, streaming its lines; rejects with the last lines on a non-zero exit. */
export const runCommand: Runner = (cmd, args, opts, onLine) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const tail: string[] = [];
    for (const [stream, pipe] of [
      ["stdout", child.stdout],
      ["stderr", child.stderr],
    ] as const) {
      let pending = "";
      pipe.setEncoding("utf8").on("data", (chunk: string) => {
        pending += chunk;
        let i;
        while ((i = pending.indexOf("\n")) >= 0) {
          const text = pending.slice(0, i);
          pending = pending.slice(i + 1);
          if (!text) continue;
          tail.push(text);
          if (tail.length > 20) tail.shift();
          onLine({ stream, text });
        }
      });
    }
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0
        ? resolve()
        : reject(
            new HttpError(
              500,
              `${cmd} ${args[0] ?? ""} exited ${code}\n${tail.join("\n")}`,
            ),
          ),
    );
  });

export type LiveOptions = {
  root: string;
  /** the game directory: its `rooms.json` and `cache/` */
  gameDir: string;
  /** the game's asset build script; null: publish only rebuilds the pack */
  assets: string | null;
  /** the built pack the upgrade switches to */
  pack: string;
  roomsDir: string;
  world: string;
  db: string;
  stateFile: string;
  operator: Operator;
  store: RoomStore;
  log: Logger;
  /** the running server's boot time (status.json `bootMs`); null while it is down */
  bootMs: () => number | null;
  run?: Runner;
  library?: () => Library;
};

export class LiveWorld {
  private readonly o: LiveOptions;
  private publishing: Promise<PublishResult> | null = null;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(o: LiveOptions) {
    this.o = o;
  }

  /** The game's rooms (`rooms.json`, written by its asset build): where each sits in the world. */
  catalog(): RoomBounds[] {
    return new GameCatalog(this.o.gameDir, this.o.root).rooms();
  }

  private library(): Library {
    return this.o.library
      ? this.o.library()
      : libraryWith();
  }

  /** The world's state: from the file while the server that booted it still runs, else the cache on disk. */
  state(): LiveState {
    const boot = this.o.bootMs();
    let saved: LiveState | null = null;
    if (existsSync(this.o.stateFile)) {
      try {
        saved = JSON.parse(readFileSync(this.o.stateFile, "utf8")) as LiveState;
      } catch (e) {
        this.o.log({ msg: "live state unreadable, starting from the boot cache", file: this.o.stateFile, err: (e as Error).message });
      }
    }
    // A state file written before boot caches were snapshotted has no `objects`: rebuild it from disk.
    if (saved && Array.isArray(saved.objects) && (boot === null || saved.bootMs === boot)) return saved;
    const objects = objectsCatalogFile(this.o.gameDir);
    return {
      bootMs: boot,
      base: previewScene(this.o.gameDir),
      objects: existsSync(objects)
        ? (
            JSON.parse(readFileSync(objects, "utf8")) as LiveState["objects"]
          ).map(({ id, key }) => ({ id, key }))
        : [],
      overlays: {},
    };
  }

  /** Runs `f` once every earlier turn has finished: one reads, queues and saves the state at a time. */
  private inTurn<T>(f: () => Promise<T>): Promise<T> {
    const run = this.turn.then(f);
    this.turn = run.catch(() => {});
    return run;
  }

  private save(state: LiveState): void {
    mkdirSync(path.dirname(this.o.stateFile), { recursive: true });
    writeFileSync(this.o.stateFile, JSON.stringify(state));
  }

  private async queue(actions: LocAction[], by: string): Promise<void> {
    if (!actions.length) return;
    await this.o.operator([
      ...operatorHead(this.o.world, this.o.db, by),
      "actions",
      JSON.stringify(actions),
    ]);
  }

  /** One in-world building step: into `room.json`, then to everyone in the room. */
  edit(
    slug: string,
    req: EditRequest,
    by: Editor,
  ): Promise<{ seq: number; actions: LocAction[] }> {
    return this.inTurn(() => this.applyEdit(slug, req, by));
  }

  private async applyEdit(
    slug: string,
    req: EditRequest,
    by: Editor,
  ): Promise<{ seq: number; actions: LocAction[] }> {
    const room = this.catalog().find((r) => r.slug === slug);
    if (!room) throw new HttpError(404, `the live world has no room "${slug}"`);
    const local = { x: req.x - room.origin.x, y: req.y - room.origin.y };
    if (
      !Number.isInteger(local.x) ||
      !Number.isInteger(local.y) ||
      local.x < 0 ||
      local.y < 0 ||
      local.x >= room.size.w ||
      local.y >= room.size.h
    )
      throw new HttpError(400, `${req.x},${req.y} is outside ${slug}`);
    const lib = this.library();
    const state = this.state();
    const entry = this.o.store.get(slug);
    const before = entry.room;
    const rot = (((req.rot ?? 0) | 0) & 3) as 0 | 1 | 2 | 3;
    let op;
    if (req.op === "place") {
      if (!req.object || lib.indexOf(req.object) < 0)
        throw new HttpError(400, `unknown object "${req.object}"`);
      if (!state.objects.some((o) => o.key === req.object))
        throw new HttpError(
          409,
          `the world booted without "${req.object}": publish, then restart the world to place it`,
        );
      op = {
        type: "place" as const,
        placement: { object: req.object, x: local.x, y: local.y, rot },
      };
    } else {
      const index = placementAt(before, lib, local);
      if (index < 0)
        throw new HttpError(404, `nothing placed at ${req.x},${req.y}`);
      op =
        req.op === "remove"
          ? { type: "remove" as const, index }
          : { type: "rotate" as const, index, rot };
    }
    const { results } = this.o.store.applyOps(slug, [{ op }], by);
    const r = results[0];
    if (!r || !("seq" in r))
      throw new HttpError(
        400,
        r && "reason" in r ? r.reason : "the edit was refused",
      );
    const after = this.o.store.get(slug).room;
    const pub = this.o.store.published(slug);
    const pubIndex =
      pub && op.type !== "place" ? placementAt(pub, lib, local) : 0;
    if (pub && pubIndex >= 0)
      this.o.store.mirrorPublished(
        slug,
        op.type === "place" ? op : { ...op, index: pubIndex },
      );
    const idOf = bootLocIds(state);
    const actions = this.diff(
      state,
      roomLocs(before, room.origin, lib, idOf),
      roomLocs(after, room.origin, lib, idOf),
    );
    await this.queue(actions, by.label);
    this.save(state);
    this.o.log({
      msg: "live edit",
      slug,
      op: req.op,
      object: req.object,
      at: [req.x, req.y],
      actions: actions.length,
      by: by.label,
    });
    return { seq: r.seq, actions };
  }

  /** Console records that take the slots `from` covers to what `to` has there. */
  private diff(
    state: LiveState,
    from: SceneLoc[],
    to: SceneLoc[],
  ): LocAction[] {
    const slot = (l: SceneLoc) => locSlot(l.x, l.y, l.level, l.shape);
    const was = new Map(from.map((l) => [slot(l), l]));
    const want = new Map(to.map((l) => [slot(l), l]));
    const base = new Map(state.base.locs.map((l) => [slot(l), l]));
    const actions: LocAction[] = [];
    for (const key of new Set([...was.keys(), ...want.keys()])) {
      const a = was.get(key) ?? null,
        b = want.get(key) ?? null;
      if (sameLoc(a, b)) continue;
      const at = b ?? a!;
      actions.push(
        ...actionsFor(state, key, base.get(key) ?? null, b, {
          x: at.x,
          y: at.y,
          level: at.level,
        }),
      );
    }
    return actions;
  }

  /**
   * Rebuild the game's assets and pack from every room, queue the pack upgrade, and queue the cache's
   * loc changes for the running world. A terrain, asset or environment change cannot be shown live:
   * `restart` then names why the world needs a restart (its next boot loads the new cache).
   */
  publish(
    slug: string | undefined,
    by: string,
    onLine: (l: Line) => void,
  ): Promise<PublishResult> {
    if (this.publishing)
      throw new HttpError(409, "a publish is already running");
    this.publishing = this.doPublish(slug, by, onLine).finally(
      () => (this.publishing = null),
    );
    return this.publishing;
  }

  private async doPublish(
    slug: string | undefined,
    by: string,
    onLine: (l: Line) => void,
  ): Promise<PublishResult> {
    const run = this.o.run ?? runCommand;
    const { root, gameDir, assets } = this.o;
    if (slug) this.o.store.get(slug);
    await this.o.store.flushAll();
    // pins what the world booted with before the build rewrites the cache on disk
    await this.inTurn(async () => this.save(this.state()));
    const roomsDir = this.o.roomsDir;
    if (assets) {
      onLine({
        stream: "stdout",
        text: `Building ${path.relative(root, gameDir)} assets from ${path.relative(root, roomsDir) || "."}`,
      });
      await run(
        process.execPath,
        ["--import", "tsx", assets],
        { cwd: root, env: { RUNIC_ROOMS_DIR: roomsDir } },
        onLine,
      );
    }
    onLine({ stream: "stdout", text: "Building the content pack" });
    await run(
      process.execPath,
      ["--import", "tsx", "packages/kit/scripts/pack.ts", "--game", gameDir],
      { cwd: root },
      onLine,
    );
    // A world that never ran has nothing to queue into: its first boot loads the new cache.
    if (!existsSync(this.o.db))
      return {
        pack: "",
        changes: 0,
        restart: [`world ${this.o.world} has not started yet`],
      };
    onLine({
      stream: "stdout",
      text: `Queueing the pack upgrade for world ${this.o.world}`,
    });
    const pack = await this.o.operator([
      ...operatorHead(this.o.world, this.o.db, by),
      "upgrade",
      this.o.pack,
    ]);
    onLine({ stream: "stderr", text: pack });
    return this.inTurn(() => this.queueCacheDiff(slug, by, pack, onLine));
  }

  /** Queues the loc changes from the boot cache to the cache on disk. */
  private async queueCacheDiff(
    slug: string | undefined,
    by: string,
    pack: string,
    onLine: (l: Line) => void,
  ): Promise<PublishResult> {
    const state = this.state();
    const plan = planPreviewScene(state.base, previewScene(this.o.gameDir));
    if (plan.kind === "rebuild") {
      onLine({
        stream: "stderr",
        text: `The world needs a restart to show changes to ${plan.reasons.join(", ")}`,
      });
      this.save(state);
      return { pack, changes: 0, restart: plan.reasons };
    }
    const base = new Map(
      state.base.locs.map((l) => [locSlot(l.x, l.y, l.level, l.shape), l]),
    );
    const actions: LocAction[] = [];
    for (const c of plan.changes) {
      const next = c.id
        ? {
            id: c.id,
            x: c.x,
            y: c.y,
            level: c.level,
            shape: c.shape,
            rotation: c.rotation,
          }
        : null;
      actions.push(
        ...actionsFor(state, c.key, base.get(c.key) ?? null, next, {
          x: c.x,
          y: c.y,
          level: c.level,
        }),
      );
    }
    if (actions.length)
      onLine({
        stream: "stdout",
        text: `Queueing ${actions.length} loc edit${actions.length === 1 ? "" : "s"} for the running world`,
      });
    await this.queue(actions, by);
    this.save(state);
    this.o.log({
      msg: "published",
      slug: slug ?? null,
      pack,
      changes: actions.length,
      by,
    });
    return { pack, changes: actions.length, restart: null };
  }
}

/** The index of the room's own placement covering a room tile (the last one placed wins), or -1. */
export function placementAt(
  room: Room,
  lib: Library,
  tile: { x: number; y: number },
): number {
  const resolved = resolvePlacements(room, lib).filter((p) => !p.fromShell);
  for (let i = resolved.length - 1; i >= 0; i--) {
    const p = resolved[i];
    const tiles = p.lib
      ? footprintTiles({ ...p, lib: p.lib })
      : [{ x: p.x, y: p.y }];
    if (tiles.some((t) => t.x === tile.x && t.y === tile.y)) return i;
  }
  return -1;
}
