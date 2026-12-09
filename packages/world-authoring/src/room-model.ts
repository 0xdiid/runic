// The room file's model (rooms/<slug>/room.json, schema 1) and the rules on its numbers: the TypeScript type, its
// bytes on disk, the size limits and region fit, the object categories and height limits, the tall-placement budget, floors and
// ground, the loc layer a shape takes on its tile, the geometry (shapes, boundary and shell, footprints, solid and
// walkable) and the host's walk. No node imports: the studio's browser editor uses it too. room.ts adds loading,
// validation and the checks.

import { floorTypes, OUTDOOR_GROUND, type FloorType } from "./floors.ts";
import { Shape } from "./loc.ts";
import type { VistaSpec } from "./vista.ts";

export type Facing = "north" | "east" | "south" | "west";

export type Region = {
  mapX: number;
  mapY: number;
  originX: number;
  originY: number;
  level: number;
};
export type Placement = {
  object: string;
  x: number;
  y: number;
  rot: 0 | 1 | 2 | 3;
  shape?: number;
  /** override the object's `solid` here (owns its tiles) */
  solid?: boolean;
  /** override whether the walk passes here (false blocks the footprint / closes the edge) */
  walkable?: boolean;
  /** world format 2 (ADR 0017): the placement's name, unique in the room (content.json `objects` keys) */
  id?: string;
};
export type Special = {
  x: number;
  y: number;
  say: string;
  tiles?: Array<{ x: number; y: number }>;
};
export type Exit = {
  name: string;
  x: number;
  y: number;
  facing: Facing;
  to: string;
  back?: string;
};
export type Boundary = "walls" | "none" | "partial";
export type Outdoor = {
  sky?: string;
  light?: "day" | "overcast" | "dusk" | "night";
  ground?: string;
  roofed?: string[];
};
export type Chain = {
  roomId: number | null;
  proposeTx: string | null;
  eta: number | null;
  liveBlock: number | null;
  pin: string | null;
};

export type Room = {
  schema: 1;
  slug: string;
  name: string;
  size: { w: number; h: number };
  region?: Region;
  floor: {
    default: string;
    tiles?: Record<string, string>;
    shapes?: Record<string, { shape: number; rot: number }>;
  };
  /** terrain height per tile, "x,y" -> 0..255 (units of 8; the tile's south-west corner) */
  heights?: Record<string, number>;
  shell: string;
  /** default "walls" ("none" when shell is "none" or ""); see `boundaryOf` */
  boundary?: Boundary;
  /** boundary "partial": the sides that get the shell */
  shellSides?: Facing[];
  /** an open-air room (absent: indoor, as before) */
  outdoor?: Outdoor;
  /** an exterior room's generated surroundings (ADR 0016; absent: the room ends at its edge, as before) */
  vista?: VistaSpec;
  placements: Placement[];
  spawn: { x: number; y: number; facing: Facing };
  specials: Record<string, Special>;
  narration: { enter: string[]; look: string[] };
  exits: Exit[];
  unreachableOk?: string[];
  status: "draft" | "review";
  chain: Chain;
  notes?: string;
  /** renderer VFX for the room: a look name, `on` / `off`, or a partial FxConfig (fx.ts) */
  fx?: string | Record<string, unknown>;
};

/**
 * The file as written back: fixed key order, 2-space indent, one line per placement / exit / special
 * tile (so a diff reads as tiles), trailing newline. Parses back to the same value.
 */
export function serializeRoom(room: Room): string {
  const ordered: Record<string, unknown> = {};
  for (const k of ["schema", "slug", "name", "size", "region", "floor", "heights", "shell", "boundary", "shellSides", "outdoor", "vista", "placements", "spawn", "specials", "narration", "exits", "unreachableOk", "status", "chain", "fx", "notes"] as const) {
    if (room[k] !== undefined) ordered[k] = room[k];
  }
  // small objects are stringified to one line and spliced back in through a marker string
  const inline: string[] = [];
  const mark = (v: unknown) => `@@inline:${inline.push(JSON.stringify(v)) - 1}@@`;
  const text = JSON.stringify(ordered, (key, value) => ((key === "placements" || key === "exits" || key === "tiles") && Array.isArray(value) ? value.map(mark) : value), 2);
  return text.replace(/"@@inline:(\d+)@@"/g, (_, i: string) => inline[Number(i)]) + "\n";
}

// ---------------------------------------------------------------- size (ADR 0016)

/** Tiles in a map square's side. */
export const REGION_SIZE = 64;
/** Tiles a room without a vista keeps clear of its square's edges. */
export const REGION_MARGIN = 8;
/** The smallest room side (room.schema.json `size` minimum). */
export const MIN_SIZE = 3;
/** The largest interior room (no vista): one map square less the 8-tile margin on each side. */
export const INTERIOR_MAX = REGION_SIZE - 2 * REGION_MARGIN;
/** The largest exterior room (with a vista): the whole map square; its surroundings are the eight squares round it. */
export const EXTERIOR_MAX = REGION_SIZE;
/** room.schema.json limits: a room slug, a special's key, a special's line and a tile's terrain height. */
export const SLUG_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const SPECIAL_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
export const SAY_MAX = 200;
export const MAX_HEIGHT_STEP = 255;
/** The ceiling of a room's sides: 64 with a vista, else 48. */
export const sizeCeiling = (room: Pick<Room, "vista">): number =>
  room.vista ? EXTERIOR_MAX : INTERIOR_MAX;

/** Tiles a room keeps to its square's edges: none with a vista (the vista squares surround it), else 8. */
export const regionMargin = (room: Pick<Room, "vista">): number =>
  room.vista ? 0 : REGION_MARGIN;
/** Whether an origin keeps the room inside its square with the margin its kind needs. */
export function originFits(
  room: Pick<Room, "vista" | "size">,
  r: { originX: number; originY: number },
): boolean {
  const m = regionMargin(room);
  return (
    r.originX >= m &&
    r.originY >= m &&
    r.originX + room.size.w <= REGION_SIZE - m &&
    r.originY + room.size.h <= REGION_SIZE - m
  );
}
/** A proposed or live room's region and size are fixed; a draft's may still move. */
export const isUnpinned = (room: Pick<Room, "chain">): boolean =>
  room.chain.pin === null &&
  room.chain.roomId === null &&
  room.chain.proposeTx === null;

// ---------------------------------------------------------------- objects

/** A library object's category (objects/library.ts `category`), in the editor's palette order. */
export const OBJECT_CATEGORIES = ["wall", "wall-decoration", "furniture", "appliance", "plant", "nature", "village", "skilling", "ruins", "tech"] as const;
export type ObjectCategory = (typeof OBJECT_CATEGORIES)[number];

/** One storey in model units: the height every object keeps unless it declares more. */
export const STOREY = 240;
/** The tallest an object may be: three storeys (a tall tree; the cache's model format allows far more). */
export const TALL_MAX = 720;
/** Triangle ceiling of an object taller than a storey (drawn from far off). */
export const TALL_BUDGET = 200;

/** Placements taller than a storey a room holds: 64, or one per 12 tiles in a larger room. */
export const TALL_PER_ROOM = 64;
export const tallPerRoom = (room: Pick<Room, "size">): number =>
  Math.max(TALL_PER_ROOM, Math.floor((room.size.w * room.size.h) / 12));

// ---------------------------------------------------------------- floors

export const floorAt = (room: Room, x: number, y: number): string =>
  room.floor.tiles?.[`${x},${y}`] ?? room.floor.default;

/** The underlay an outdoor room's ground is: `outdoor.ground`, else its default floor when that is an underlay, else meadow. Undefined indoors. */
export function groundOf(
  room: Room,
  floors: Readonly<Record<string, Pick<FloorType, "kind">>> = floorTypes(),
): string | undefined {
  if (!room.outdoor) return undefined;
  if (room.outdoor.ground) return room.outdoor.ground;
  return floors[room.floor.default]?.kind === "underlay"
    ? room.floor.default
    : OUTDOOR_GROUND;
}

// ---------------------------------------------------------------- loc layers

/** The layer a loc shape takes on its tile: walls, wall decorations, scenery, ground decoration (one loc each). */
export const locLayer = (shape: number): number =>
  shape <= Shape.WALL_RECT_CORNER
    ? 0
    : shape <= 8
      ? 1
      : shape === Shape.FLOOR_DECORATION
        ? 3
        : 2;
/** The key of the slot a loc fills: its tile, level and layer. */
export const locSlot = (
  x: number,
  y: number,
  level: number,
  shape: number,
): string => `${x},${y},${level},${locLayer(shape)}`;

// ---------------------------------------------------------------- geometry

export const WALL_SHAPES = new Set<number>([
  Shape.WALL,
  Shape.WALL_TRI_CORNER,
  Shape.WALL_CORNER,
  Shape.WALL_RECT_CORNER,
  Shape.WALL_DIAGONAL,
]);
export const isWallShape = (shape: number): boolean => WALL_SHAPES.has(shape);
export const isDecorationShape = (shape: number): boolean =>
  shape === Shape.WALL_DECORATION_INSIDE ||
  shape === Shape.WALL_DECORATION_OUTSIDE;
/** Shapes that cover their footprint; the rest sit on their tile only. */
export const coversFootprint = (shape: number): boolean =>
  shape === Shape.NORMAL || shape === Shape.NORMAL_DIAGONAL;

/** Wall rotation for the side of the room a perimeter tile is on (0 west, 1 north, 2 east, 3 south). */
export const FACING_ROTATION: Record<Facing, 0 | 1 | 2 | 3> = {
  west: 0,
  north: 1,
  east: 2,
  south: 3,
};
export const ROTATION_FACING: Facing[] = ["west", "north", "east", "south"];

/** Which sides of the room a tile lies on (a corner lies on two). */
export function perimeterSides(
  room: Pick<Room, "size">,
  x: number,
  y: number,
): Facing[] {
  const out: Facing[] = [];
  if (x === 0) out.push("west");
  if (y === room.size.h - 1) out.push("north");
  if (x === room.size.w - 1) out.push("east");
  if (y === 0) out.push("south");
  return out;
}

/** The room's boundary: the file's `boundary`, else "none" for a shell of "none" / "" (the editor's open-air rooms), else "walls". */
export function boundaryOf(room: Pick<Room, "boundary" | "shell">): Boundary {
  return (
    room.boundary ?? (room.shell === "none" || !room.shell ? "none" : "walls")
  );
}

/** The sides that get the shell: all four for "walls", none for "none", `shellSides` for "partial". */
export function shellSides(
  room: Pick<Room, "boundary" | "shell" | "shellSides">,
): Set<Facing> {
  const b = boundaryOf(room);
  if (b === "walls") return new Set(ROTATION_FACING);
  if (b === "none") return new Set();
  return new Set(room.shellSides ?? []);
}

/**
 * The shell on every perimeter tile of a walled side that is not in `wallTiles` ("x,y" of the tiles whose own
 * placements hold a wall): WALL facing out on the sides, WALL_CORNER where two walled sides meet (rotation 0 NW,
 * 1 NE, 2 SE, 3 SW) when the shell object has that shape, else a WALL facing the first side.
 */
export function shellTiles(
  room: Pick<Room, "size" | "boundary" | "shell" | "shellSides">,
  wallTiles: Set<string>,
  hasCorner: boolean,
): Array<{ x: number; y: number; rot: 0 | 1 | 2 | 3; shape: number }> {
  const walled = shellSides(room);
  const out: Array<{
    x: number;
    y: number;
    rot: 0 | 1 | 2 | 3;
    shape: number;
  }> = [];
  if (!walled.size) return out;
  for (let x = 0; x < room.size.w; x++) {
    for (let y = 0; y < room.size.h; y++) {
      const sides = perimeterSides(room, x, y).filter((s) => walled.has(s));
      if (!sides.length || wallTiles.has(`${x},${y}`)) continue;
      if (sides.length === 2 && hasCorner) {
        const rot = sides.includes("west")
          ? sides.includes("north")
            ? 0
            : 3
          : sides.includes("north")
            ? 1
            : 2;
        out.push({ x, y, rot, shape: Shape.WALL_CORNER });
      } else
        out.push({ x, y, rot: FACING_ROTATION[sides[0]], shape: Shape.WALL });
    }
  }
  return out;
}

/** A placement's `solid` (it owns its tiles): the placement's override, else the object's (default true). */
export const solidOf = (p: { solid?: boolean; lib?: { solid?: boolean } }): boolean =>
  p.solid ?? p.lib?.solid !== false;
/** Whether the walk passes a placement: the placement's override, else the object's `walkable`, else not solid. */
export const walkableOf = (p: {
  solid?: boolean;
  walkable?: boolean;
  lib?: { solid?: boolean; walkable?: boolean };
}): boolean => p.walkable ?? p.lib?.walkable ?? !solidOf(p);

/** Tiles a placement covers: for a shape that covers its footprint, `sizeX` x `sizeY` (east-west by north-south at rotation 0) turned by the rotation; else its own tile. */
export function footprintTiles(p: {
  x: number;
  y: number;
  rot: number;
  shape: number;
  lib: { sizeX?: number; sizeY?: number };
}): Array<{ x: number; y: number }> {
  if (!coversFootprint(p.shape)) return [{ x: p.x, y: p.y }];
  let sx = p.lib.sizeX ?? 1;
  let sy = p.lib.sizeY ?? 1;
  if (p.rot === 1 || p.rot === 3) [sx, sy] = [sy, sx];
  const out: Array<{ x: number; y: number }> = [];
  for (let dx = 0; dx < sx; dx++)
    for (let dy = 0; dy < sy; dy++) out.push({ x: p.x + dx, y: p.y + dy });
  return out;
}

// ---------------------------------------------------------------- the walk

/** A solid wall piece: rotation 0 west, 1 north, 2 east, 3 south (CollisionMap.addWall); a corner closes rotation and rotation + 1. */
export type Wall = { x: number; y: number; rotation: number; corner: boolean };

/** The wall a placement the walk does not pass is: WALL and WALL_CORNER close edges, other shapes none. */
export function wallOf(p: {
  x: number;
  y: number;
  rot: number;
  shape: number;
}): Wall | undefined {
  if (p.shape !== Shape.WALL && p.shape !== Shape.WALL_CORNER) return undefined;
  return {
    x: p.x,
    y: p.y,
    rotation: p.rot,
    corner: p.shape === Shape.WALL_CORNER,
  };
}

const DIRS = ["W", "N", "E", "S"] as const;
const STEP = { W: [-1, 0], N: [0, 1], E: [1, 0], S: [0, -1] } as const;
const OPPOSITE = { W: "E", N: "S", E: "W", S: "N" } as const;

/** The edges the walls close, as "x,y,D" (D: W, N, E or S) from both tiles of each edge. */
export function closedEdges(walls: Wall[]): Set<string> {
  const edges = new Set<string>();
  const close = (x: number, y: number, dir: (typeof DIRS)[number]) => {
    edges.add(`${x},${y},${dir}`);
    edges.add(`${x + STEP[dir][0]},${y + STEP[dir][1]},${OPPOSITE[dir]}`);
  };
  for (const w of walls) {
    close(w.x, w.y, DIRS[w.rotation & 3]);
    if (w.corner) close(w.x, w.y, DIRS[(w.rotation + 1) & 3]);
  }
  return edges;
}

/**
 * Free tiles inside `bounds` the anchor cannot reach, with the host's step rules (apps/client Avatars canStep):
 * the target is free, no wall on the crossed edge, a diagonal only when both cardinal legs are allowed. Returned
 * as "x,y" from the bounds' south-west corner.
 */
export function unreachableTiles(d: {
  anchor: { x: number; y: number };
  bounds: { x0: number; y0: number; x1: number; y1: number };
  blocked: Iterable<string>;
  walls: Wall[];
}): string[] {
  const { x0, y0, x1, y1 } = d.bounds;
  const blocked = new Set(d.blocked);
  const edges = closedEdges(d.walls);
  const free = (x: number, y: number) =>
    x >= x0 && x <= x1 && y >= y0 && y <= y1 && !blocked.has(`${x},${y}`);
  const card = (x: number, y: number, dx: number, dy: number) => {
    const dir = dx === -1 ? "W" : dx === 1 ? "E" : dy === 1 ? "N" : "S";
    return free(x + dx, y + dy) && !edges.has(`${x},${y},${dir}`);
  };
  const can = (x: number, y: number, dx: number, dy: number) =>
    dx === 0 || dy === 0
      ? card(x, y, dx, dy)
      : free(x + dx, y + dy) &&
        card(x, y, dx, 0) &&
        card(x, y, 0, dy) &&
        card(x + dx, y, 0, dy) &&
        card(x, y + dy, dx, 0);
  const start = d.anchor;
  const seen = new Set([`${start.x},${start.y}`]);
  const queue = [[start.x, start.y]];
  while (queue.length) {
    const [x, y] = queue.shift()!;
    for (const dx of [-1, 0, 1])
      for (const dy of [-1, 0, 1]) {
        if (
          (dx || dy) &&
          can(x, y, dx, dy) &&
          !seen.has(`${x + dx},${y + dy}`)
        ) {
          seen.add(`${x + dx},${y + dy}`);
          queue.push([x + dx, y + dy]);
        }
      }
  }
  const out: string[] = [];
  for (let x = x0; x <= x1; x++)
    for (let y = y0; y <= y1; y++)
      if (free(x, y) && !seen.has(`${x},${y}`)) out.push(`${x - x0},${y - y0}`);
  return out;
}
