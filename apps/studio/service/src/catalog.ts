// The game's generated catalogs for the operator console (#/admin): rooms (rooms.json, game.json
// environments and each room's room.json floor and placements), object usage across rooms, the client's VFX
// tables, the item caches (game.json `cache.source` obj.json and `engine.items`) and the chain deployments. Everything but the VFX tables is read from files; a missing file is an empty
// list, a malformed one an error.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { GROUND_FLOOR } from "../../../../packages/world-authoring/src/floors.ts";
import { FX_LOOKS } from "../../../../packages/world-authoring/src/fx.ts";
import { objectsCatalogFile, roomsCatalogFile } from "../../../../packages/world-authoring/src/room.ts";
import { gameArt, gameCacheSource, gameData, type GameManifest } from "../../../../tools/game.mjs";
import type { RoomBounds, RoomCard } from "../../src/api-types.ts";

type Row = Record<string, unknown>;
/** A JSON file, or `fallback` when it does not exist; a file that does not parse throws naming it. */
const readJson = <T>(file: string, fallback: T): T => {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
};

/** The room the world tile (x, y) is in, by rooms.json bounds. */
export function roomAt(
  rooms: RoomBounds[],
  x: number,
  y: number,
): string | null {
  return (
    rooms.find(
      (r) =>
        x >= r.origin.x &&
        x < r.origin.x + r.size.w &&
        y >= r.origin.y &&
        y < r.origin.y + r.size.h,
    )?.slug ?? null
  );
}

/** A room's single-spot features in world tiles, by room slug (the game's studio service `roomFeatures`). */
export type RoomFeatures = () => Record<string, Array<{ kind: string; x: number; y: number }>>;

export class GameCatalog {
  readonly dir: string;
  readonly root: string;
  readonly features: RoomFeatures;
  constructor(dir: string, root: string, features: RoomFeatures = () => ({})) {
    this.dir = dir;
    this.root = root;
    this.features = features;
  }

  private manifest(): GameManifest {
    return readJson(path.join(this.dir, "game.json"), {} as GameManifest);
  }

  /** the folder of the game's token art (game.json `deploy.art`), or null */
  art(): string | null {
    return gameArt(this.dir, this.manifest()) ?? null;
  }

  rooms(): RoomBounds[] {
    return readJson<RoomBounds[]>(roomsCatalogFile(this.dir), []).map((r) => ({ slug: r.slug, name: r.name, origin: r.origin, size: r.size }));
  }

  roomCards(): RoomCard[] {
    const features = this.features();
    const envs: Array<{
      bounds: { x: number; y: number };
      sky?: string;
      tint?: string;
      fx?: { look?: string };
    }> = this.manifest().client?.environments ?? [];
    const inGame = readJson<Array<RoomBounds & Row>>(roomsCatalogFile(this.dir), []);
    const cards: RoomCard[] = inGame.map((r) => {
      const env = envs.find(
        (e) => e.bounds.x === r.origin.x && e.bounds.y === r.origin.y,
      );
      const file = path.join(this.dir, "rooms", r.slug, "room.json");
      const room = readJson<Row>(file, {});
      const floor = (room.floor as Row | undefined) ?? {};
      return {
        slug: r.slug,
        name: r.name,
        origin: r.origin,
        size: r.size,
        spawn: (r.spawn as RoomCard["spawn"]) ?? null,
        exits: ((r.exits as RoomCard["exits"] | undefined) ?? []).map((e) => ({
          name: e.name,
          to: e.to,
          x: e.x,
          y: e.y,
          facing: e.facing,
        })),
        features: (features[r.slug] ?? []).map((f) => ({
          kind: f.kind,
          x: f.x - r.origin.x,
          y: f.y - r.origin.y,
        })),
        env: env
          ? {
              sky: env.sky ?? null,
              tint: env.tint ?? null,
              look: env.fx?.look ?? null,
            }
          : null,
        floor: {
          default: String(floor.default ?? GROUND_FLOOR),
          tiles: (floor.tiles as Record<string, string> | undefined) ?? {},
        },
        placements: (
          (room.placements as RoomCard["placements"] | undefined) ?? []
        ).map((p) => ({ object: p.object, x: p.x, y: p.y, rot: p.rot ?? 0 })),
        hasRoomFile: existsSync(file),
        inGame: true,
      };
    });
    const roomsDir = path.join(this.dir, "rooms");
    const drafts = existsSync(roomsDir)
      ? readdirSync(roomsDir)
          .filter(
            (s) =>
              !inGame.some((r) => r.slug === s) &&
              existsSync(path.join(roomsDir, s, "room.json")),
          )
          .sort()
      : [];
    for (const slug of drafts) {
      const room = readJson<Row>(path.join(roomsDir, slug, "room.json"), {});
      const floor = (room.floor as Row | undefined) ?? {};
      const spawn = room.spawn as { x: number; y: number } | undefined;
      cards.push({
        slug,
        name: String(room.name ?? slug),
        origin: { x: 0, y: 0 },
        size: (room.size as RoomCard["size"] | undefined) ?? { w: 0, h: 0 },
        spawn: spawn ? { x: spawn.x, y: spawn.y, level: 0 } : null,
        exits: ((room.exits as RoomCard["exits"] | undefined) ?? []).map((e) => ({
          name: e.name,
          to: e.to,
          x: e.x,
          y: e.y,
          facing: e.facing,
        })),
        features: [],
        env: null,
        floor: {
          default: String(floor.default ?? GROUND_FLOOR),
          tiles: (floor.tiles as Record<string, string> | undefined) ?? {},
        },
        placements: (
          (room.placements as RoomCard["placements"] | undefined) ?? []
        ).map((p) => ({ object: p.object, x: p.x, y: p.y, rot: p.rot ?? 0 })),
        hasRoomFile: true,
        inGame: false,
      });
    }
    return cards;
  }

  /** objects.json rows plus how many placements each object has, and in which rooms */
  objects(): {
    objects: Array<{ id: number; key: string; name: string; note?: string }>;
    usage: Record<string, { count: number; rooms: string[] }>;
  } {
    const usage: Record<string, { count: number; rooms: string[] }> = {};
    const roomsDir = path.join(this.dir, "rooms");
    const slugs = existsSync(roomsDir)
      ? readdirSync(roomsDir).filter((s) =>
          existsSync(path.join(roomsDir, s, "room.json")),
        )
      : [];
    for (const slug of slugs) {
      for (const p of readJson<{ placements?: Array<{ object: string }> }>(
        path.join(roomsDir, slug, "room.json"),
        {},
      ).placements ?? []) {
        const u = (usage[p.object] ??= { count: 0, rooms: [] });
        u.count++;
        if (!u.rooms.includes(slug)) u.rooms.push(slug);
      }
    }
    return {
      objects: readJson(objectsCatalogFile(this.dir), []),
      usage,
    };
  }

  items(): {
    objs: Array<{ id: number; name: string; model?: number }>;
    items: Record<string, unknown>;
  } {
    const game = this.manifest();
    const items = game.engine?.items;
    const cache = gameCacheSource(this.dir, game);
    return {
      objs: cache ? readJson(path.join(cache, "obj.json"), []) : [],
      items: items ? readJson(path.join(gameData(this.dir, game), items), {}) : {},
    };
  }

  /**
   * The client's VFX tables and the looks (world-authoring fx.ts). The tables are imported at run time: to the
   * service's NodeNext typecheck apps/client is a CommonJS package, so a static import does not compile.
   */
  async effects(): Promise<{
    particles: Record<string, unknown>;
    effects: Record<string, number>;
    periods: number[];
    palette: number[];
    looks: Record<string, unknown>;
  }> {
    const vfx = (file: string) => import(new URL(`../../../client/render/vfx/${file}`, import.meta.url).href);
    const [{ PARTICLE_PRESETS }, { FX_EFFECT, FX_PERIODS, FX_PALETTE }] = (await Promise.all([vfx("particles/presets.ts"), vfx("fxcodes.ts")])) as [
      { PARTICLE_PRESETS: Record<string, unknown> },
      { FX_EFFECT: Record<string, number>; FX_PERIODS: number[]; FX_PALETTE: number[] },
    ];
    return { particles: PARTICLE_PRESETS, effects: FX_EFFECT, periods: FX_PERIODS, palette: FX_PALETTE, looks: FX_LOOKS };
  }

  /** The game's deployments/<chain id>.json, one card per chain */
  deployments(): Array<{
    chainId: number;
    file: string;
    explorer: string | null;
    contracts: Array<{ name: string; address: string }>;
    extra: Record<string, unknown>;
  }> {
    const dir = path.join(this.dir, "deployments");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => /^\d+\.json$/.test(f))
      .map((f) => {
        const dep = readJson<Row>(path.join(dir, f), {});
        const chainId = Number(dep.chainId ?? f.replace(".json", ""));
        const contracts: Array<{ name: string; address: string }> = [];
        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(dep)) {
          if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v))
            contracts.push({ name: k, address: v });
          else if (k !== "chainId") extra[k] = v;
        }
        return {
          chainId,
          file: `deployments/${f}`,
          explorer: EXPLORERS[chainId] ?? null,
          contracts,
          extra,
        };
      });
  }
}

const EXPLORERS: Record<number, string> = {
  8453: "https://basescan.org",
  84532: "https://sepolia.basescan.org",
  11011: "https://explorer-sepolia.shape.network",
  360: "https://shapescan.xyz",
};
