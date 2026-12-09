// The room file (rooms/<slug>/room.json, docs/mvd/ROOM-BUILDER-SPEC.md §4; its type is room-model.ts): loading
// and schema validation (rooms/schema/room.schema.json through schema.ts), the placements the build sees
// (the file's plus the shell it fills in), the host data a client needs to play the room (blocked tiles,
// wall edges, specials, narration), reachability with the host's step rules, and `check`: every rule of
// §4 as machine-readable issues.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { floorTypes, isBlockedFloor } from "./floors.ts";
import { heightCap, libraryObjects, type LibraryObject } from "./objects/library.ts";
import { INDOOR_SKY, LIGHT_TINT, OUTDOOR_SKY } from "./environment.ts";
import { Shape } from "./loc.ts";
import { modelOffenders, sceneOffenders, type Offender, type ScenePlacement } from "./overlap.ts";
import { centredOrigin, isVistaSquare, nextFreeSquare, nextFreeVistaSquare, ownerOf, readRegions, squareKey, writeRegions, type Regions } from "./regions.ts";
import {
    boundaryOf,
    coversFootprint,
    EXTERIOR_MAX,
    floorAt,
    footprintTiles,
    groundOf,
    INTERIOR_MAX,
    isDecorationShape,
    isUnpinned,
    isWallShape,
    originFits,
    perimeterSides,
    REGION_MARGIN,
    REGION_SIZE,
    serializeRoom,
    shellTiles,
    sizeCeiling,
    solidOf,
    STOREY,
    tallPerRoom,
    unreachableTiles,
    walkableOf,
    wallOf,
    type Facing,
    type Placement,
    type Region,
    type Room,
    type Special,
    type Wall,
} from "./room-model.ts";
import { describeSimulation } from "./content/check.ts";
import type { ContentInfo } from "./content/run.ts";
import { validateSchema, type SchemaIssue } from "./schema.ts";
import { objectFxProblems, roomFxProblems, roomFxRangeNotes } from "./fx.ts";
import { vistaIssues } from "./vista.ts";
import { loadVistaRules, vistaObject } from "./vista-build.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
/** The repository root (packages/world-authoring/src -> ../../..). */
export const REPO_ROOT = path.resolve(here, "../../..");
export const SCHEMA_FILE = path.join(REPO_ROOT, "packages/world-authoring/schema/room.schema.json");

export type { Boundary, Chain, Exit, Facing, Outdoor, Placement, Region, Room, Special } from "./room-model.ts";
export {
    boundaryOf,
    closedEdges,
    coversFootprint,
    EXTERIOR_MAX,
    FACING_ROTATION,
    floorAt,
    footprintTiles,
    groundOf,
    INTERIOR_MAX,
    isDecorationShape,
    isUnpinned,
    isWallShape,
    originFits,
    perimeterSides,
    regionMargin,
    ROTATION_FACING,
    serializeRoom,
    shellSides,
    sizeCeiling,
    solidOf,
    TALL_PER_ROOM,
    tallPerRoom,
    unreachableTiles,
    walkableOf,
    WALL_SHAPES,
    type Wall,
} from "./room-model.ts";

/** draft | review from the file; proposed | live from the chain fields the deploy flow records (M4). */
export type RoomStatus = "draft" | "review" | "proposed" | "live";

export function roomStatus(room: Room): RoomStatus {
    if (room.chain.liveBlock !== null) return "live";
    if (room.chain.roomId !== null || room.chain.proposeTx !== null) return "proposed";
    return room.status;
}

// ---------------------------------------------------------------- loading

let schemaCache: Record<string, unknown> | undefined;
export function roomSchema(): Record<string, unknown> {
    schemaCache ??= JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as Record<string, unknown>;
    return schemaCache;
}

/** Schema issues for a parsed value; empty means it is a `Room`. */
export function validateRoomShape(value: unknown): SchemaIssue[] {
    return validateSchema(roomSchema(), value);
}

export function roomFile(roomsDir: string, slug: string): string {
    return path.join(roomsDir, slug, "room.json");
}

// The studio's contract with a game's asset build: `in-game.json` lists the game's rooms in order (a save keeps
// its room's index, so publishing appends) and `<slug>/published.json` is the copy an owner approved, which the
// build uses in place of room.json, the working copy. The build writes the catalogs the operator console reads
// into the game directory: `rooms.json` (where each room sits in the world) and `objects.json` (the library
// objects with their loc ids).
export const inGameFile = (roomsDir: string): string => path.join(roomsDir, "in-game.json");
export const publishedFile = (roomsDir: string, slug: string): string => path.join(roomsDir, slug, "published.json");
export const roomsCatalogFile = (gameDir: string): string => path.join(gameDir, "rooms.json");
export const objectsCatalogFile = (gameDir: string): string => path.join(gameDir, "objects.json");

export function listRooms(roomsDir: string): string[] {
    if (!existsSync(roomsDir)) return [];
    return readdirSync(roomsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(roomFile(roomsDir, d.name)))
        .map((d) => d.name)
        .sort();
}

export class RoomFileError extends Error {
    readonly file: string;
    readonly issues: SchemaIssue[];
    constructor(file: string, issues: SchemaIssue[]) {
        super(`${file}: ${issues.map((i) => `${i.path} ${i.message}`).join("; ")}`);
        this.file = file;
        this.issues = issues;
    }
}

/** Parse and schema-check a room file; the slug must match its directory. */
export function loadRoom(roomsDir: string, slug: string): Room {
    const file = roomFile(roomsDir, slug);
    if (!existsSync(file)) throw new RoomFileError(file, [{ path: "$", message: "no such room file" }]);
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
        throw new RoomFileError(file, [{ path: "$", message: `not JSON: ${(err as Error).message}` }]);
    }
    const issues = validateRoomShape(parsed);
    if (issues.length) throw new RoomFileError(file, issues);
    const room = parsed as Room;
    if (room.slug !== slug) throw new RoomFileError(file, [{ path: "$.slug", message: `"${room.slug}" does not match the directory "${slug}"` }]);
    return room;
}

// ---------------------------------------------------------------- geometry

export type ResolvedPlacement = Placement & { shape: number; lib: LibraryObject; fromShell: boolean };

export class Library {
    readonly objects: LibraryObject[];
    readonly byKey: Map<string, LibraryObject>;
    constructor(objects: LibraryObject[] = libraryObjects()) {
        this.objects = objects;
        this.byKey = new Map(objects.map((o) => [o.key, o]));
    }
    get(key: string): LibraryObject | undefined {
        return this.byKey.get(key);
    }
    /** Position in the library order: the loc and model id offset. */
    indexOf(key: string): number {
        return this.objects.findIndex((o) => o.key === key);
    }
}

// ---------------------------------------------------------------- size (ADR 0016)

const hex = (rgb: number): string => "#" + rgb.toString(16).padStart(6, "0");
/** The sky colour and light tint ("#rrggbb") the client draws the room under. */
export function roomEnvironment(room: Pick<Room, "outdoor" | "boundary" | "shell">): { sky: string; tint: string } {
    return {
        sky: room.outdoor?.sky ?? hex(room.outdoor || boundaryOf(room) === "none" ? OUTDOOR_SKY : INDOOR_SKY),
        tint: hex(room.outdoor ? LIGHT_TINT[room.outdoor.light ?? "day"] : 0xffffff),
    };
}

/**
 * The file's placements with shapes defaulted, plus the shell on every perimeter tile that has no
 * wall-shaped placement of its own: WALL facing out on the sides, WALL_CORNER on the four corners
 * (rotation 0 NW, 1 NE, 2 SE, 3 SW). Unknown objects are kept with `lib` undefined for `check` to report;
 * the shell is skipped for tiles whose own placements already hold a wall. Boundary "none" adds no shell;
 * "partial" adds it only on `shellSides` (a corner of one walled side gets a straight piece).
 */
export function resolvePlacements(room: Room, lib: Library): Array<Omit<ResolvedPlacement, "lib"> & { lib: LibraryObject | undefined }> {
    const out: Array<Omit<ResolvedPlacement, "lib"> & { lib: LibraryObject | undefined }> = [];
    const wallTiles = new Set<string>();
    for (const p of room.placements) {
        const o = lib.get(p.object);
        const shape = p.shape ?? o?.shapes[0] ?? Shape.NORMAL;
        if (isWallShape(shape)) wallTiles.add(`${p.x},${p.y}`);
        out.push({ ...p, shape, lib: o, fromShell: false });
    }
    const shell = lib.get(room.shell);
    for (const t of shellTiles(room, wallTiles, !!shell?.shapes.includes(Shape.WALL_CORNER))) out.push({ object: room.shell, ...t, lib: shell, fromShell: true });
    return out;
}

export function regionOf(room: Room): Region {
    if (!room.region) throw new Error(`${room.slug}: no region allocated yet (run check)`);
    return room.region;
}

export const worldX = (r: Region, x: number): number => r.mapX * REGION_SIZE + r.originX + x;
export const worldY = (r: Region, y: number): number => r.mapY * REGION_SIZE + r.originY + y;

export function anchorAndBounds(room: Room): { anchor: { x: number; y: number; level: number }; bounds: { x0: number; y0: number; x1: number; y1: number } } {
    const r = regionOf(room);
    return {
        anchor: { x: worldX(r, room.spawn.x), y: worldY(r, room.spawn.y), level: r.level },
        bounds: { x0: worldX(r, 0), y0: worldY(r, 0), x1: worldX(r, room.size.w - 1), y1: worldY(r, room.size.h - 1) },
    };
}

/** The `osrs.*` part of a registry uri / pin for this room. */
export function hintsString(room: Room): string {
    const { anchor: a, bounds: b } = anchorAndBounds(room);
    return `osrs.anchor=${a.x},${a.y},${a.level};osrs.bounds=${b.x0},${b.y0},${b.x1},${b.y1}`;
}

/** Every tile of a special (its own and `tiles`). */
export function specialTiles(s: Special): Array<{ x: number; y: number }> {
    return [{ x: s.x, y: s.y }, ...(s.tiles ?? [])];
}

// ---------------------------------------------------------------- host data

/** `host.json` of a bundle (schema 1): what a client needs to play the room, in world tiles. */
export type HostData = {
    schema: 1;
    slug: string;
    name: string;
    anchor: { x: number; y: number; level: number };
    bounds: { x0: number; y0: number; x1: number; y1: number };
    /** `osrs.anchor=…;osrs.bounds=…`, the hint part of the pin */
    hints: string;
    /** tiles under solid furniture, "x,y" */
    blocked: string[];
    /** solid wall pieces: rotation 0 west, 1 north, 2 east, 3 south (CollisionMap.addWall); a corner closes rotation and rotation + 1 */
    walls: Wall[];
    /** one entry per narrated tile */
    specials: Array<{ key: string; x: number; y: number; say: string }>;
    narration: { enter: string[]; look: string[] };
    exits: Array<{ name: string; x: number; y: number; facing: Facing; to: string }>;
    /** free tiles the spawn cannot reach, local "x,y" (the file's `unreachableOk` when the check passed) */
    unreachable: string[];
    /** outdoor rooms only (absent indoors, so an indoor room's host.json is unchanged): the sky and light the client applies */
    outdoor?: { sky: string | null; light: "day" | "overcast" | "dusk" | "night" };
};

export function hostData(room: Room, lib: Library): HostData {
    const r = regionOf(room);
    const blocked = new Set<string>();
    const walls: Wall[] = [];
    for (const pl of resolvePlacements(room, lib)) {
        if (!pl.lib) throw new Error(`${room.slug}: unknown object ${pl.object}`);
        if (walkableOf(pl)) continue;
        if (coversFootprint(pl.shape)) {
            for (const t of footprintTiles({ ...pl, lib: pl.lib })) blocked.add(`${worldX(r, t.x)},${worldY(r, t.y)}`);
        } else {
            const w = wallOf(pl);
            if (w) walls.push({ ...w, x: worldX(r, w.x), y: worldY(r, w.y) });
        }
    }
    // floors no one walks on (water)
    for (let x = 0; x < room.size.w; x++) for (let y = 0; y < room.size.h; y++) if (isBlockedFloor(floorAt(room, x, y))) blocked.add(`${worldX(r, x)},${worldY(r, y)}`);
    const { anchor, bounds } = anchorAndBounds(room);
    const specials: HostData["specials"] = [];
    for (const [key, s] of Object.entries(room.specials)) for (const t of specialTiles(s)) specials.push({ key, x: worldX(r, t.x), y: worldY(r, t.y), say: s.say });
    const d: HostData = {
        schema: 1,
        slug: room.slug,
        name: room.name,
        anchor,
        bounds,
        hints: hintsString(room),
        blocked: [...blocked].sort(),
        walls,
        specials,
        narration: { enter: [...room.narration.enter], look: [...room.narration.look] },
        exits: room.exits.map((e) => ({ name: e.name, x: worldX(r, e.x), y: worldY(r, e.y), facing: e.facing, to: e.to })),
        unreachable: [],
    };
    d.unreachable = unreachableTiles(d);
    if (room.outdoor) d.outdoor = { sky: room.outdoor.sky?.toLowerCase() ?? null, light: room.outdoor.light ?? "day" };
    return d;
}

// ---------------------------------------------------------------- overlap report

export function roomScene(room: Room, lib: Library): ScenePlacement[] {
    const r = regionOf(room);
    return resolvePlacements(room, lib)
        .filter((p): p is ResolvedPlacement => !!p.lib)
        .map((p) => ({
            key: p.object,
            mesh: p.shape === Shape.WALL_CORNER && p.lib.cornerMesh ? p.lib.cornerMesh : p.lib.mesh,
            x: worldX(r, p.x),
            y: worldY(r, p.y),
            shape: p.shape,
            rotation: p.rot,
            sizeX: p.lib.sizeX ?? 1,
            sizeY: p.lib.sizeY ?? 1,
        }));
}

// A scene offender's `where` holds placement tags (`key@worldX,worldY/s<shape>r<rot>[index]`, overlap.ts
// placedTris). Admins and the AI see room tiles and plain words instead, with what to change.
const TAG = /^([A-Za-z0-9_-]+)@(\d+),(\d+)\/s(\d+)r(\d)\[\d+\][ab]?$/;
const SHAPE_NAME: Record<number, string> = { [Shape.WALL]: "wall", [Shape.WALL_CORNER]: "wall corner", 4: "wall decoration" };
function placementWords(tag: string, r: Region): { text: string; tile: string; wall: boolean } | null {
    const m = TAG.exec(tag.trim());
    if (!m) return null;
    const [, key, wx, wy, shape, rot] = m;
    const tile = `${Number(wx) - worldX(r, 0)},${Number(wy) - worldY(r, 0)}`;
    const kind = SHAPE_NAME[Number(shape)];
    return { text: `${key} (${kind ? `${kind}, ` : ""}tile ${tile}, rot ${rot})`, tile, wall: Number(shape) === Shape.WALL || Number(shape) === Shape.WALL_CORNER };
}

export function sceneMessage(o: Offender, r: Region): string {
    if (o.kind === "floor") {
        const a = placementWords(o.where, r);
        return `${a?.text ?? o.where} has a face lying flat on the floor, where the floor is drawn: it flickers. Lift that face 1-2 units or drop it (skip "bottom").`;
    }
    const [ta, tb] = o.where.split(" vs ");
    const a = placementWords(ta ?? "", r);
    const b = placementWords(tb ?? "", r);
    if (!a || !b) return `${o.where}: ${o.detail}`;
    const area = /(\d+) sq units/.exec(o.detail)?.[1];
    const fix = a.wall && b.wall
        ? "Where two wall pieces meet end to end their end faces coincide: skip the touching end face on one of them (\"skip\": [\"pz\"] or [\"nz\"]), or shorten that piece by 2 units."
        : "Move one of them, or change one object so its faces sit 1-2 units in front of or behind the other's.";
    return `${a.text} and ${b.text} have faces in the same plane${area ? ` (${area} sq units)` : ""}, so they flicker in game. ${fix}`;
}

function sceneAt(o: Offender, r: Region): string | undefined {
    return placementWords(o.where.split(" vs ")[0] ?? "", r)?.tile;
}

/** The three overlap checks (overlap.ts) over the library's models and the placed room. */
export function overlapReport(room: Room, lib: Library): { model: Offender[]; scene: Offender[] } {
    // per model: the authored geometry (a DSL wobble bends it as a whole afterwards; dsl.ts interpret)
    const model = lib.objects.flatMap((o) => [...modelOffenders(o.key, o.authored?.mesh ?? o.mesh, o.volumes ?? []), ...(o.cornerMesh ? modelOffenders(`${o.key}(corner)`, o.authored?.cornerMesh ?? o.cornerMesh, o.cornerVolumes ?? []) : [])]);
    const scene = roomScene(room, lib);
    // SceneBuilder.addLoc WALL_DECORATION_INSIDE: the offset is the decorDisplacement of the wall loc on the tile
    const wallAt = new Map<string, number>();
    for (const s of scene) if (s.shape === Shape.WALL || s.shape === Shape.WALL_CORNER) wallAt.set(`${s.x},${s.y}`, lib.get(s.key)!.decorDisplacement ?? 16);
    return { model, scene: sceneOffenders(scene, (x, y) => wallAt.get(`${x},${y}`) ?? 16) };
}

// ---------------------------------------------------------------- check

export type Issue = { rule: string; message: string; at?: string };

export type CheckResult = {
    ok: boolean;
    slug: string;
    errors: Issue[];
    warnings: Issue[];
    info: {
        status: RoomStatus;
        region?: Region;
        placements: number;
        shellPlacements: number;
        triangles: number;
        blocked: number;
        walls: number;
        freeTiles: number;
        unreachable: string[];
        hints?: string;
        /** world format 2: present only when the room has a content.json or placement ids (content/run.ts) */
        content?: ContentInfo;
    };
};

export type CheckOptions = {
    roomsDir?: string;
    /** `regions.json` path (default `<roomsDir>/regions.json`); false = never write it */
    regionsFile?: string | false;
    lib?: Library;
    /** the other rooms, for exits (default: read from roomsDir) */
    rooms?: Map<string, Room>;
    /** run the geometric overlap checker (slow-ish, on by default) */
    overlaps?: boolean;
};

/**
 * Allocate a region for a room without one and record it (room.json is not written here; the caller
 * does, see `check`). Returns the region and whether regions.json changed.
 */
export function ensureRegion(room: Room, regions: Regions): { region: Region; allocated: boolean; issues: Issue[] } {
    const issues: Issue[] = [];
    const held = regions[room.slug];
    // a draft that changed kind (gained or lost a vista) or outgrew its margin is re-allocated / re-centred
    // (ADR 0016); a proposed room's region never moves
    if (room.region && isUnpinned(room)) {
        const wantVista = !!room.vista;
        if (wantVista !== isVistaSquare(room.region)) {
            const rest = { ...regions };
            delete rest[room.slug];
            const sq = wantVista ? nextFreeVistaSquare(rest) : nextFreeSquare(rest);
            regions[room.slug] = sq;
            return { region: { ...sq, ...centredOrigin(room.size.w, room.size.h), level: room.region.level }, allocated: true, issues };
        }
        if (!originFits(room, room.region)) {
            const region = { ...room.region, ...centredOrigin(room.size.w, room.size.h) };
            if (!held) regions[room.slug] = { mapX: region.mapX, mapY: region.mapY };
            return { region, allocated: true, issues };
        }
    }
    if (room.region) {
        const sq = { mapX: room.region.mapX, mapY: room.region.mapY };
        const owner = ownerOf(regions, sq);
        if (owner && owner !== room.slug) issues.push({ rule: "region", message: `square ${squareKey(sq)} is allocated to "${owner}" in regions.json`, at: "$.region" });
        else if (held && squareKey(held) !== squareKey(sq)) issues.push({ rule: "region", message: `regions.json holds ${squareKey(held)} for this room, the file says ${squareKey(sq)}`, at: "$.region" });
        else if (!held) {
            regions[room.slug] = sq;
            return { region: room.region, allocated: true, issues };
        }
        return { region: room.region, allocated: false, issues };
    }
    const fits = held && isVistaSquare(held) === !!room.vista;
    const sq = fits ? held : room.vista ? nextFreeVistaSquare(regions) : nextFreeSquare(regions);
    if (!fits) regions[room.slug] = sq;
    const region: Region = { ...sq, ...centredOrigin(room.size.w, room.size.h), level: 0 };
    return { region, allocated: true, issues };
}

export function checkRoom(room: Room, opts: CheckOptions = {}): CheckResult {
    const errors: Issue[] = [];
    const warnings: Issue[] = [];
    const err = (rule: string, message: string, at?: string) => errors.push({ rule, message, at });
    const warn = (rule: string, message: string, at?: string) => warnings.push({ rule, message, at });
    const lib = opts.lib ?? new Library();
    const { w, h } = room.size;
    const inside = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h;
    const tile = (x: number, y: number) => `${x},${y}`;

    // region: bounds inside the square with the margin
    const r = room.region;
    const ceiling = sizeCeiling(room);
    if (w > ceiling || h > ceiling) err("size", `the room is ${w} x ${h}; ${room.vista ? "an exterior room" : "a room without a vista"} is at most ${ceiling} x ${ceiling}${room.vista ? "" : " (an outdoor room with a vista may be 64 x 64)"}`, "$.size");
    if (r) {
        if (!originFits(room, r))
            err("bounds", room.vista ? `the ${w} x ${h} room at origin (${r.originX},${r.originY}) runs out of its map square` : `the ${w} x ${h} room at origin (${r.originX},${r.originY}) does not keep ${REGION_MARGIN} tiles to every region edge`, "$.region");
        if (room.vista && !isVistaSquare(r)) err("region", `an exterior room needs a square of its own in the vista band (m${r.mapX}_${r.mapY} is not one; check re-allocates a draft)`, "$.region");
    } else err("region", "no region allocated (check writes one for a new slug)", "$.region");
    // the vista: outdoor only; its biomes and their objects must resolve
    if (room.vista) {
        if (!room.outdoor) err("vista", "a vista needs an outdoor room (set outdoor)", "$.vista");
        if (boundaryOf(room) === "walls") warn("vista", "the room is walled all round: its vista is only seen over the walls", "$.boundary");
        const rules = loadVistaRules(room.vista.pack);
        for (const m of vistaIssues(room.vista, rules, (k) => vistaObject(lib, k), floorTypes())) err("vista", m, "$.vista");
    }

    // objects, shapes, floors
    const resolved = resolvePlacements(room, lib);
    let triangles = 0;
    resolved.forEach((p, i) => {
        const at = p.fromShell ? `shell@${tile(p.x, p.y)}` : `$.placements[${i}]`;
        if (!p.lib) return err("object", `unknown object "${p.object}"`, at);
        if (!p.lib.shapes.includes(p.shape)) err("object", `${p.object} has no shape ${p.shape} (it offers ${p.lib.shapes.join(", ")})`, at);
        triangles += (p.shape === Shape.WALL_CORNER && p.lib.cornerMesh ? p.lib.cornerMesh : p.lib.mesh).faces.length;
    });
    // the boundary: a wall shell on the sides it covers; none for an open-air room
    const boundary = boundaryOf(room);
    const hasShell = room.shell !== "none" && room.shell !== "";
    if (boundary !== "none" || hasShell) {
        if (!hasShell) err("object", `boundary "${boundary}" needs a wall object as the shell`, "$.shell");
        else if (!lib.get(room.shell)) err("object", `unknown shell object "${room.shell}"`, "$.shell");
        else if (!lib.get(room.shell)!.shapes.includes(Shape.WALL)) err("object", `shell object "${room.shell}" is not a wall`, "$.shell");
        else if (boundary === "none") warn("boundary", `boundary is "none": the shell "${room.shell}" is not built (set shell to "none")`, "$.shell");
    }
    if (boundary === "partial" && !room.shellSides?.length) err("boundary", `boundary "partial" needs shellSides (the sides that get the shell)`, "$.shellSides");
    if (boundary !== "partial" && room.shellSides) warn("boundary", `shellSides is only read with boundary "partial" (this room's is "${boundary}")`, "$.shellSides");
    const types = floorTypes();
    const floors = new Set(Object.keys(types));
    if (!floors.has(room.floor.default)) err("floor", `unknown floor type "${room.floor.default}"`, "$.floor.default");
    for (const [k, v] of Object.entries(room.floor.tiles ?? {})) {
        const [x, y] = k.split(",").map(Number);
        if (!inside(x, y)) err("bounds", `floor tile ${k} is outside the ${w} x ${h} room`, `$.floor.tiles["${k}"]`);
        if (!floors.has(v)) err("floor", `unknown floor type "${v}"`, `$.floor.tiles["${k}"]`);
    }
    const ground = groundOf(room);
    if (room.outdoor?.ground !== undefined && types[room.outdoor.ground]?.kind !== "underlay")
        err("floor", `outdoor.ground "${room.outdoor.ground}" is not an underlay floor (${Object.keys(types).filter((k) => types[k].kind === "underlay").join(", ")})`, "$.outdoor.ground");
    for (const k of Object.keys(room.floor.shapes ?? {})) {
        const [x, y] = k.split(",").map(Number);
        const at = `$.floor.shapes["${k}"]`;
        if (!inside(x, y)) err("bounds", `floor shape tile ${k} is outside the ${w} x ${h} room`, at);
        else if (types[floorAt(room, x, y)]?.kind !== "overlay") err("floor", `floor shape on ${k}: its floor "${floorAt(room, x, y)}" is an underlay (only an overlay is cut)`, at);
        else if (!ground) warn("floor", `floor shape on ${k}: an indoor room has no ground underlay, so the cut part draws black (make the room outdoor)`, at);
    }
    for (const k of Object.keys(room.heights ?? {})) {
        const [x, y] = k.split(",").map(Number);
        if (!inside(x, y)) err("bounds", `height tile ${k} is outside the ${w} x ${h} room`, `$.heights["${k}"]`);
    }
    for (const k of room.outdoor?.roofed ?? []) {
        const [x, y] = k.split(",").map(Number);
        if (!inside(x, y)) err("bounds", `roofed tile ${k} is outside the ${w} x ${h} room`, "$.outdoor.roofed");
    }
    // tiles no one stands on: floors like water, and the footprints of objects the walk does not pass
    const blockedAt = new Map<string, string>();
    for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) if (isBlockedFloor(floorAt(room, x, y))) blockedAt.set(tile(x, y), `${floorAt(room, x, y)} floor`);

    // bounds and overlaps of placements
    const solidAt = new Map<string, string>();
    const wallAt = new Map<string, string>();
    const anythingAt = new Map<string, string[]>();
    resolved.forEach((p, i) => {
        if (!p.lib) return;
        const at = p.fromShell ? `shell@${tile(p.x, p.y)}` : `$.placements[${i}]`;
        const label = `${p.object}@${tile(p.x, p.y)}`;
        const tiles = footprintTiles({ ...p, lib: p.lib });
        for (const t of tiles) {
            if (!inside(t.x, t.y)) err("bounds", `${label} covers ${tile(t.x, t.y)}, outside the ${w} x ${h} room`, at);
            anythingAt.set(tile(t.x, t.y), [...(anythingAt.get(tile(t.x, t.y)) ?? []), p.object]);
        }
        if (coversFootprint(p.shape) && !walkableOf(p)) for (const t of tiles) if (!blockedAt.has(tile(t.x, t.y))) blockedAt.set(tile(t.x, t.y), label);
        if (coversFootprint(p.shape) && solidOf(p)) {
            for (const t of tiles) {
                const prev = solidAt.get(tile(t.x, t.y));
                if (prev) err("overlap", `two solid objects on ${tile(t.x, t.y)}: ${prev} and ${label}`, at);
                else solidAt.set(tile(t.x, t.y), label);
            }
        }
        if (isWallShape(p.shape)) {
            // one wall object per tile (Scene.newWall); runs that meet need a corner shape
            const prev = wallAt.get(tile(p.x, p.y));
            if (prev) err("overlap", `two walls on ${tile(p.x, p.y)}: ${prev} and ${label}`, at);
            else wallAt.set(tile(p.x, p.y), label);
        }
        if (isDecorationShape(p.shape) && !resolved.some((q) => q !== p && q.x === p.x && q.y === p.y && isWallShape(q.shape))) warn("decoration", `${label} is a wall decoration on a tile without a wall`, at);
    });

    if (!inside(room.spawn.x, room.spawn.y)) err("spawn", `spawn ${tile(room.spawn.x, room.spawn.y)} is outside the room`, "$.spawn");
    else if (blockedAt.has(tile(room.spawn.x, room.spawn.y)) || solidAt.has(tile(room.spawn.x, room.spawn.y)))
        err("spawn", `spawn ${tile(room.spawn.x, room.spawn.y)} is under ${blockedAt.get(tile(room.spawn.x, room.spawn.y)) ?? solidAt.get(tile(room.spawn.x, room.spawn.y))}`, "$.spawn");

    // specials: inside, and on a placed object
    for (const [key, s] of Object.entries(room.specials)) {
        for (const t of specialTiles(s)) {
            if (!inside(t.x, t.y)) err("special", `special "${key}" at ${tile(t.x, t.y)} is outside the room`, `$.specials.${key}`);
            else if (!anythingAt.has(tile(t.x, t.y))) err("special", `special "${key}" at ${tile(t.x, t.y)} is not on a placed object`, `$.specials.${key}`);
        }
    }

    // exits: on the room's edge (the shell, when it has one), facing out, resolvable
    if (!opts.rooms && !opts.roomsDir) throw new Error("checkRoom needs the other rooms (rooms or roomsDir)");
    const rooms = opts.rooms ?? loadOtherRooms(opts.roomsDir!, room.slug);
    room.exits.forEach((e, i) => {
        const at = `$.exits[${i}]`;
        const sides = inside(e.x, e.y) ? perimeterSides(room, e.x, e.y) : [];
        if (!sides.length) err("exit", `exit "${e.name}" at ${tile(e.x, e.y)} is not on the ${boundary === "none" ? "room's edge" : "shell"}`, at);
        else if (!sides.includes(e.facing)) err("exit", `exit "${e.name}" at ${tile(e.x, e.y)} faces ${e.facing}; that tile is on the ${sides.join("/")} side`, at);
        if (blockedAt.has(tile(e.x, e.y)) || solidAt.has(tile(e.x, e.y))) err("exit", `exit "${e.name}" tile ${tile(e.x, e.y)} is under ${blockedAt.get(tile(e.x, e.y)) ?? solidAt.get(tile(e.x, e.y))}`, at);
        if (e.to === room.slug) err("exit", `exit "${e.name}" leads to this room`, at);
        else {
            const target = rooms.get(e.to);
            if (!target) err("exit", `exit "${e.name}" leads to "${e.to}", which is not a room in ${opts.roomsDir ?? "the rooms checked against"}`, at);
            else {
                const st = roomStatus(target);
                if (st !== "live" && st !== "proposed") warn("exit", `exit "${e.name}" leads to "${e.to}", which is ${st} (it must be proposed before this exit can be)`, at);
                if (e.back && !target.exits.some((x) => x.to === room.slug && x.name === e.back)) warn("exit", `"${e.to}" has no return exit named "${e.back}" leading here`, at);
            }
        }
    });
    for (const u of room.unreachableOk ?? []) {
        const [x, y] = u.split(",").map(Number);
        if (!inside(x, y)) err("bounds", `unreachableOk tile ${u} is outside the room`, "$.unreachableOk");
    }

    // reachability (needs a region for world tiles; a placeholder is fine for the walk itself)
    let host: HostData | undefined;
    const geometryOk = errors.every((e) => e.rule !== "object" && e.rule !== "bounds");
    if (geometryOk) {
        const withRegion: Room = r ? room : { ...room, region: { ...centredOrigin(w, h), mapX: 0, mapY: 0, level: 0 } };
        host = hostData(withRegion, lib);
        const ok = new Set(room.unreachableOk ?? []);
        const bad = host.unreachable.filter((t) => !ok.has(t));
        if (bad.length) err("reachability", `${bad.length} free tile(s) the spawn cannot reach: ${bad.join(" ")} (list them in unreachableOk if that is the design)`);
        for (const t of ok) if (!host.unreachable.includes(t)) warn("reachability", `unreachableOk lists ${t}, which is reachable`);
        if (host.unreachable.length === 0 && host.blocked.length === 0 && resolved.every((p) => p.fromShell)) warn("empty", "the room has no placements of its own");
    }

    // budgets: the library enforces its own on construction; here the placed objects' totals
    const over = lib.objects.filter((o) => o.mesh.faces.length > o.budget || (o.cornerMesh?.faces.length ?? 0) > o.budget);
    for (const o of over) err("budget", `${o.key}: ${o.mesh.faces.length} triangles over its budget ${o.budget}`);
    // heights: one storey unless the object declares more (library.ts heightCap, at most TALL_MAX), and a
    // room budget of tall placements (each is drawn from far off and over its neighbours)
    const placedKeys = new Set(resolved.map((p) => p.object));
    for (const o of lib.objects.filter((o) => placedKeys.has(o.key))) {
        const top = -Math.min(0, ...o.mesh.vertices.map((v) => v[1]), ...(o.cornerMesh?.vertices.map((v) => v[1]) ?? []));
        const cap = heightCap(o);
        if (top > cap) err("height", `${o.key} is ${top} tall, over its cap of ${cap}`);
    }
    const tall = resolved.filter((p) => p.lib && heightCap(p.lib) > STOREY);
    const tallBudget = tallPerRoom(room);
    if (tall.length > tallBudget) err("height", `${tall.length} placements taller than a storey; the room budget is ${tallBudget}`);
    else if (tall.length > tallBudget / 2) warn("height", `${tall.length} placements taller than a storey (budget ${tallBudget})`);

    // renderer fx: the room's own, and the hints on the objects it places
    for (const msg of roomFxProblems(room.fx, "fx")) err("fx", msg, "$.fx");
    for (const msg of roomFxRangeNotes(room.fx)) warn("fx", msg, "$.fx");
    for (const o of lib.objects.filter((o) => placedKeys.has(o.key))) for (const msg of objectFxProblems(o.fx, `${o.key}.fx`)) err("fx", msg);

    // the overlap checker over the placed room
    if (geometryOk && r && opts.overlaps !== false) {
        const rep = overlapReport(room, lib);
        for (const o of rep.model) err("overlap-model", `${o.where}: ${o.detail}`);
        for (const o of rep.scene) err("overlap-scene", sceneMessage(o, r), sceneAt(o, r));
    }

    const freeTiles = w * h - (host?.blocked.length ?? solidAt.size);
    return {
        ok: errors.length === 0,
        slug: room.slug,
        errors,
        warnings,
        info: {
            status: roomStatus(room),
            region: r,
            placements: resolved.length,
            shellPlacements: resolved.filter((p) => p.fromShell).length,
            triangles,
            blocked: host?.blocked.length ?? solidAt.size,
            walls: host?.walls.length ?? wallAt.size,
            freeTiles,
            unreachable: host?.unreachable ?? [],
            hints: r ? hintsString(room) : undefined,
        },
    };
}

export function loadOtherRooms(roomsDir: string, except?: string): Map<string, Room> {
    const out = new Map<string, Room>();
    for (const slug of listRooms(roomsDir)) {
        if (slug === except) continue;
        try {
            out.set(slug, loadRoom(roomsDir, slug));
        } catch {
            // a broken sibling is its own check's problem
        }
    }
    return out;
}

export function describeCheck(c: CheckResult): string[] {
    const lines = [`${c.ok ? "OK" : "FAIL"} ${c.slug} (${c.info.status}): ${c.errors.length} error(s), ${c.warnings.length} warning(s)`];
    const i = c.info;
    lines.push(`  ${i.placements} placements (${i.shellPlacements} from the shell), ${i.triangles} triangles, ${i.blocked} blocked tiles, ${i.walls} wall pieces, ${i.freeTiles} free tiles` + (i.unreachable.length ? `, unreachable ${i.unreachable.join(" ")}` : "") + (i.hints ? `; ${i.hints}` : ""));
    const k = i.content;
    if (k) lines.push(`  content (format ${k.format}): ${k.objects} objects with behaviour, ${k.npcs} people, ${k.items} ground items, ${k.zones} areas, ${k.triggers} triggers, ${k.dialogue} conversations here; ${k.quests} quests in the world${k.allocated ? "; stage values allocated in world/ids.lock.json" : ""}`);
    const sim = k ? describeSimulation(k) : null;
    if (sim) lines.push(`  ${sim}`);
    for (const e of c.errors) lines.push(`  error   [${e.rule}] ${e.message}${e.at ? ` (${e.at})` : ""}`);
    for (const w of c.warnings) lines.push(`  warning [${w.rule}] ${w.message}${w.at ? ` (${w.at})` : ""}`);
    return lines;
}

/**
 * `check <slug>`: load, allocate a region for a new slug (writing room.json and regions.json), run every
 * rule. Schema failures are returned as errors (rule "schema") instead of thrown.
 */
export function checkSlug(slug: string, opts: CheckOptions & { roomsDir: string }): CheckResult {
    const roomsDir = opts.roomsDir;
    const regionsFile = opts.regionsFile === undefined ? path.join(roomsDir, "regions.json") : opts.regionsFile;
    let room: Room;
    try {
        room = loadRoom(roomsDir, slug);
    } catch (e) {
        if (e instanceof RoomFileError) return { ok: false, slug, errors: e.issues.map((i) => ({ rule: "schema", message: i.message, at: i.path })), warnings: [], info: { status: "draft", placements: 0, shellPlacements: 0, triangles: 0, blocked: 0, walls: 0, freeTiles: 0, unreachable: [] } };
        throw e;
    }
    const regionIssues: Issue[] = [];
    if (regionsFile !== false) {
        const regions = readRegions(regionsFile);
        const { region, allocated, issues } = ensureRegion(room, regions);
        regionIssues.push(...issues);
        if (!issues.length && (allocated || !room.region)) {
            room.region = region;
            writeRegions(regionsFile, regions);
            // the file gets its region (immutable from here on)
            writeFileSync(roomFile(roomsDir, slug), serializeRoom(room));
        }
    }
    const result = checkRoom(room, opts);
    if (regionIssues.length) {
        result.errors.unshift(...regionIssues);
        result.ok = false;
    }
    return result;
}
