import { INDOOR_SKY as DUSK, OUTDOOR_SKY as SKY, LIGHT_TINT } from "../../../../packages/world-authoring/src/environment.ts";
export { LIGHT_TINT } from "../../../../packages/world-authoring/src/environment.ts";
// The Build stage (spec §5 "Authoring stage"): the draft drawn with three.js from the library's real meshes,
// lit as the client lights them, with picking, drag to move, armed placement with a ghost and a green/red
// footprint, wall cutaway by camera angle, the tile grid, quarter-turn camera (Q/E), floor paint, the arrival
// point and doors. It never edits the room itself: every change is an `Op` handed to the host, which sends it
// through the service like any other edit. Renders on demand (state change, hover, camera motion); `bench`
// renders every frame to measure.
//
// Space: one tile = 1, x east, y up, z south (north is -z). Room tile (x, y) spans x..x+1, -(y+1)..-y.

import * as THREE from "three";

import type { Ghost } from "../model/ghosts.ts";
import { defaultShape, isDecorationShape, isWallShape, Shape, type Library } from "../model/library.ts";
import { groundOf } from "../../../../packages/world-authoring/src/room-model.ts";
import type { Op } from "../model/ops.ts";
import { blockedTiles, byKey, isOpenAir, footprintOf, footprintTiles, impliedShell, inBounds, isShellTile, outwardEdges, placementProblems, rotOfEdge, shapeOf, solidTiles, wallPlacement, FACING_OF_EDGE, type Edge } from "../model/rules.ts";
import { canGrowTo, grownEdit } from "../model/size.ts";
import { BLOCK, vistaOf, type Vista } from "../model/vista.ts";
import { GROW_STEP, sizeCeiling, HEIGHT_UNIT, MAX_HEIGHT_STEP, tileKey, type Facing, type Light, type Placement, type Room, type Rot } from "../model/room.ts";
import { ghostMaterials, lit, type LibraryMeshEntry } from "../render/meshes.ts";
import type { Selection } from "../state/useEditor.ts";

export type StageTool = "select" | "floor" | "height" | "spawn" | "exit";
export type PeerTag = { key: string; x: number; y: number; label: string; colour: string; alpha: number };
export type TrailTint = { x: number; y: number; colour: string; intensity: number };
/** A Describe it proposal drawn into the room (spec §7.1 "tracing paper"): `id` changes when the proposal does. */
export type GhostLayer = { id: string; items: Ghost[]; lib: Library; meshes: Map<string, LibraryMeshEntry>; highlight: { x: number; y: number } | null; hidden: boolean };

export type StageInput = {
    room: Room;
    lib: Library;
    meshes: Map<string, LibraryMeshEntry>;
    selection: Selection;
    tool: StageTool;
    armed: string | null;
    armedRot: Rot;
    floorKey: string;
    grid: boolean;
    /** Build accepts edits; otherwise the stage only shows the room */
    editable: boolean;
    peers: PeerTag[];
    trail: TrailTint[];
    unreachable: Set<string>;
    /** where a new door leads by default (another room), or null when there is no other room yet */
    doorTo: string | null;
    /** a proposal's ghosts, or none */
    ghosts?: GhostLayer | null;
};

export type StageHost = {
    select: (s: Selection) => void;
    dispatch: (op: Op, label: string) => void;
    hover: (t: { x: number; y: number } | null) => void;
    toast: (text: string) => void;
    /** stop placing the armed object (a press on a placed object picks that one up instead) */
    disarm: () => void;
};

const GROUND = 0x20232d;
/** a floor key the library does not list (a stale room): drawn neutral grey */
const UNKNOWN_FLOOR = 0x66686c;
/** height brush: one stroke raises or lowers each tile by this many height units (8 model units each) */
export const HEIGHT_STEP = 2;
/**
 * The editor's stand-in for the client's light presets (the client applies `outdoor.light` itself, W2): a
 * colour multiplied over every lit model, the floor and the sky. Day is the editor's usual light.
 */
const mul = (a: number, b: number): number => (Math.round((((a >> 16) & 255) * ((b >> 16) & 255)) / 255) << 16) | (Math.round((((a >> 8) & 255) * ((b >> 8) & 255)) / 255) << 8) | Math.round(((a & 255) * (b & 255)) / 255);
const darken = (rgb: number, k: number): number => (Math.round(((rgb >> 16) & 255) * k) << 16) | (Math.round(((rgb >> 8) & 255) * k) << 8) | Math.round((rgb & 255) * k);
const OK = 0x45c07a;
/** proposed, not real yet (the CRT blue of the spec's colour world); moves in amber, removals in red */
const PROPOSED = 0x8fc7e8;
/** the tint multiplied over a ghost's lit colours: light, so the model still reads, and blue */
const GHOST_TINT = 0xc4e4f7;
const MOVED = 0xe4c27b;
type GhostPart = { group: THREE.Object3D; tiles: Array<{ x: number; y: number }>; mats: THREE.Material[]; fills: THREE.MeshBasicMaterial[]; lines: THREE.LineDashedMaterial[]; base: number; rest: number; appearAt: number };
const BAD = 0xe46a62;
const POLAR = 0.93;
const EDGE_OUT: Record<number, [number, number]> = { 0: [-1, 0], 1: [0, -1], 2: [1, 0], 3: [0, 1] }; // W N E S → (x, z)
const ARROW: Record<Facing, number> = { north: 0, east: -Math.PI / 2, south: Math.PI, west: Math.PI / 2 };

type Part = { obj: THREE.Object3D; edge: number; perimeter: boolean; decor: boolean };
type Hit = { x: number; y: number; fx: number; fy: number };
type Drag =
    | { kind: "maybe"; index: number; sx: number; sy: number; grab: { x: number; y: number }; started: boolean; to: { x: number; y: number } | null }
    | { kind: "paint"; tiles: Map<string, string | null>; erase: boolean }
    | { kind: "height"; tiles: Set<string>; dir: 1 | -1 }
    | { kind: "pan"; sx: number; sy: number; target: THREE.Vector3 };

/** The camera's turn survives switching to the plan and back. */
let lastAz = Math.PI / 4;

const reduced = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const xyOf = (key: string): { x: number; y: number } => {
    const [x, y] = key.split(",").map(Number);
    return { x, y };
};

function nearestEdge(fx: number, fy: number): Edge {
    const d: Array<[Edge, number]> = [["W", fx], ["E", 1 - fx], ["N", fy], ["S", 1 - fy]];
    d.sort((a, b) => a[1] - b[1]);
    return d[0][0];
}

export class StageScene {
    readonly renderer: THREE.WebGLRenderer;
    private scene = new THREE.Scene();
    private camera = new THREE.PerspectiveCamera(30, 1, 0.1, 400);
    private world = new THREE.Group();
    private placementsGroup = new THREE.Group();
    private overlay = new THREE.Group(); // selection, hover, ghosts
    private floorGroup = new THREE.Group();
    private paintGroup = new THREE.Group();
    private tintGroup = new THREE.Group();
    private ghostGroup = new THREE.Group();
    /** an exterior room's vista (ADR 0016), ghosted round the playable area; never picked */
    private vistaGroup = new THREE.Group();
    private vistaKey = "";
    private vista: Vista | null = null;
    private vistaMeshes: Map<string, LibraryMeshEntry> | null = null;
    private ghostParts: GhostPart[] = [];
    private ghostId = "";
    /** px of the stage covered at each edge by the floating chrome (the Describe it card at the bottom, the
     *  library and the inspector at the sides, the top bar): the room is drawn smaller and centred in what is left */
    private inset = { top: 0, right: 0, bottom: 0, left: 0 };
    private insetNow = { top: 0, right: 0, bottom: 0, left: 0 };
    private grid: THREE.LineSegments | null = null;
    private spawn = new THREE.Group();
    private exits = new THREE.Group();
    private parts: Part[] = [];
    private byIndex = new Map<number, THREE.Group>();
    private ray = new THREE.Raycaster();
    private ndc = new THREE.Vector2();
    private target = new THREE.Vector3();
    private az = lastAz;
    private azGoal = lastAz;
    private radius = 25;
    /** the view aims this far past the target towards the camera, so the room clears the Describe bar */
    private lead = 0;
    private dirty = true;
    private raf = 0;
    private built: { room: Room | null; meshes: Map<string, LibraryMeshEntry> | null } = { room: null, meshes: null };
    private fitted = "";
    private input: StageInput | null = null;
    private hoverHit: Hit | null = null;
    private drag: Drag | null = null;
    private dropKey: string | null = null;
    private settling: Array<{ g: THREE.Object3D; t0: number }> = [];
    private labels: HTMLElement;
    private tagEls = new Map<string, HTMLElement>();
    private groundMat = new THREE.MeshBasicMaterial({ color: GROUND });
    /** the stage's own model materials, tinted by an outdoor room's light (the shared MATERIALS stay white for turntables) */
    private mats: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial] = [new THREE.MeshBasicMaterial({ vertexColors: true }), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false })];
    /** the floor as a height field (outdoor rooms and rooms with heights); null: the flat floor and paint planes */
    private terrain: THREE.Mesh | null = null;
    /** corner heights in tiles, "x,y" → the SW corner of tile (x, y) */
    private corners = new Map<string, number>();
    private disposed = false;
    private ro: ResizeObserver;

    private canvas: HTMLCanvasElement;
    private host: StageHost;

    constructor(canvas: HTMLCanvasElement, labels: HTMLElement, host: StageHost) {
        this.canvas = canvas;
        this.host = host;
        this.labels = labels;
        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
        this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
        this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
        this.scene.background = new THREE.Color(DUSK);
        this.scene.fog = new THREE.Fog(DUSK, 40, 90);
        const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), this.groundMat);
        ground.rotation.x = -Math.PI / 2;
        ground.position.y = -0.02;
        this.scene.add(ground, this.world);
        this.world.add(this.vistaGroup, this.floorGroup, this.paintGroup, this.tintGroup, this.placementsGroup, this.spawn, this.exits, this.ghostGroup, this.overlay);
        this.ro = new ResizeObserver(() => this.resize());
        this.ro.observe(canvas.parentElement ?? canvas);
        this.resize();
        canvas.addEventListener("pointerdown", this.onDown);
        canvas.addEventListener("pointermove", this.onMove);
        canvas.addEventListener("pointerup", this.onUp);
        canvas.addEventListener("pointercancel", this.onCancel);
        canvas.addEventListener("pointerleave", this.onLeave);
        canvas.addEventListener("wheel", this.onWheel, { passive: false });
        canvas.addEventListener("contextmenu", (e) => e.preventDefault());
        canvas.addEventListener("dragover", this.onDragOver);
        canvas.addEventListener("drop", this.onDrop);
        canvas.addEventListener("dragleave", this.onLeave);
        this.kick();
    }

    dispose(): void {
        this.disposed = true;
        cancelAnimationFrame(this.raf);
        this.ro.disconnect();
        this.renderer.dispose();
        for (const el of this.tagEls.values()) el.remove();
    }

    /* ------------------------------------------------------------------------------------------- state */

    update(input: StageInput): void {
        const prev = this.input;
        this.input = input;
        if (input.room !== this.built.room || input.meshes !== this.built.meshes) this.rebuild();
        const fit = `${input.room.slug}:${input.room.size.w}x${input.room.size.h}`;
        if (fit !== this.fitted) {
            this.fitted = fit;
            this.zoomed = false;
            const m = Math.max(input.room.size.w, input.room.size.h);
            // aim a little past the centre towards the camera so the room clears the Describe bar
            this.target.set(input.room.size.w / 2, 0.3, -input.room.size.h / 2);
            this.lead = m * 0.06;
            this.radius = this.fitRadius();
        }
        if (!prev || prev.grid !== input.grid || prev.editable !== input.editable) this.applyVisibility();
        if (!prev || prev.trail !== input.trail || prev.unreachable !== input.unreachable || prev.editable !== input.editable) this.drawTints();
        const g = input.ghosts ?? null;
        const gid = g ? `${g.id}|${g.items.length}` : "";
        if (gid !== this.ghostId || (g && prev?.ghosts?.meshes !== g.meshes) || input.room !== prev?.room) this.drawGhosts();
        if (g?.highlight !== prev?.ghosts?.highlight || g?.hidden !== prev?.ghosts?.hidden) this.styleGhosts();
        this.drawOverlay();
        this.drawTags();
        this.dirty = true;
        this.kick();
    }

    /* ------------------------------------------------------------------------------------------ ghosts */

    /** The proposal's ghosts: translucent blue models that breathe, over dashed footprints; they arrive one by one. */
    private drawGhosts(): void {
        const g = this.input?.ghosts ?? null;
        const fresh = (g ? `${g.id}|${g.items.length}` : "") !== this.ghostId;
        this.ghostId = g ? `${g.id}|${g.items.length}` : "";
        for (const p of this.ghostParts) for (const m of [...p.mats, ...p.fills, ...p.lines]) m.dispose();
        this.ghostGroup.clear();
        this.ghostParts = [];
        if (!g) return;
        const t0 = performance.now();
        g.items.forEach((item, i) => {
            const part: GhostPart = { group: new THREE.Group(), tiles: item.tiles, mats: [], fills: [], lines: [], base: 0.62, rest: 0.62, appearAt: fresh && !reduced() ? t0 + i * 70 : 0 };
            const colour = item.kind === "remove" ? BAD : item.kind === "move" ? MOVED : PROPOSED;
            if (item.placement && item.kind !== "remove") {
                const mat = new THREE.MeshBasicMaterial({ vertexColors: true, color: GHOST_TINT, transparent: true, opacity: 0.62, depthWrite: false });
                const built = this.placementGroup(item.placement, g.lib, [mat, mat], g.meshes);
                if (built) part.group.add(built.group);
                part.mats.push(mat);
            }
            if (item.kind === "remove" && item.placement) {
                // the thing that would go, washed red over the real one
                const mat = new THREE.MeshBasicMaterial({ vertexColors: true, color: BAD, transparent: true, opacity: 0.35, depthWrite: false });
                const built = this.placementGroup(item.placement, this.input!.lib, [mat, mat]);
                if (built) {
                    built.group.scale.setScalar(1.02);
                    part.group.add(built.group);
                }
                part.mats.push(mat);
                part.base = part.rest = 0.35;
            }
            if (item.kind === "spawn") {
                const ring = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.36, 32), new THREE.MeshBasicMaterial({ color: PROPOSED, transparent: true, opacity: 0.8, depthWrite: false }));
                ring.rotation.x = -Math.PI / 2;
                ring.position.set(item.tiles[0].x + 0.5, 0.02, -(item.tiles[0].y + 0.5));
                part.group.add(ring);
                part.fills.push(ring.material as THREE.MeshBasicMaterial);
            }
            const fp = this.dashedFootprint(item.tiles, colour, item.kind === "floor" ? 0.28 : 0.12);
            part.group.add(fp.group);
            part.fills.push(fp.fill);
            part.lines.push(fp.line);
            this.ghostGroup.add(part.group);
            this.ghostParts.push(part);
        });
        this.styleGhosts();
    }

    private dashedFootprint(tiles: Array<{ x: number; y: number }>, color: number, fill: number): { group: THREE.Group; fill: THREE.MeshBasicMaterial; line: THREE.LineDashedMaterial } {
        const g = new THREE.Group();
        const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: fill, depthWrite: false });
        const line = new THREE.LineDashedMaterial({ color, transparent: true, opacity: 0.95, dashSize: 0.16, gapSize: 0.1 });
        const set = new Set(tiles.map((t) => tileKey(t.x, t.y)));
        const segs: number[] = [];
        for (const t of tiles) {
            const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
            m.rotation.x = -Math.PI / 2;
            m.position.set(t.x + 0.5, 0.018, -(t.y + 0.5));
            g.add(m);
            const y0 = -t.y,
                y1 = -(t.y + 1);
            if (!set.has(tileKey(t.x - 1, t.y))) segs.push(t.x, 0.02, y0, t.x, 0.02, y1);
            if (!set.has(tileKey(t.x + 1, t.y))) segs.push(t.x + 1, 0.02, y0, t.x + 1, 0.02, y1);
            if (!set.has(tileKey(t.x, t.y - 1))) segs.push(t.x, 0.02, y0, t.x + 1, 0.02, y0);
            if (!set.has(tileKey(t.x, t.y + 1))) segs.push(t.x, 0.02, y1, t.x + 1, 0.02, y1);
        }
        const lg = new THREE.BufferGeometry();
        lg.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
        const ls = new THREE.LineSegments(lg, line);
        ls.computeLineDistances();
        g.add(ls);
        mat.userData.base = fill;
        return { group: g, fill: mat, line };
    }

    /** Highlight (a hovered change row) and hide (Hold to compare). */
    private styleGhosts(): void {
        const g = this.input?.ghosts;
        this.ghostGroup.visible = !!g && !g.hidden;
        const hl = g?.highlight ?? null;
        for (const p of this.ghostParts) {
            const on = !!hl && p.tiles.some((t) => t.x === hl.x && t.y === hl.y);
            const dim = !!hl && !on;
            for (const f of p.fills) f.opacity = (f.userData.base ?? 0.8) * (on ? 3 : dim ? 0.5 : 1);
            for (const l of p.lines) l.opacity = dim ? 0.35 : 0.95;
            p.base = on ? 0.8 : dim ? p.rest * 0.5 : p.rest;
        }
        this.dirty = true;
        this.kick();
    }

    /** Breathing and the staggered arrival; true while anything is still moving. */
    private animateGhosts(t: number): boolean {
        if (!this.ghostParts.length || !this.ghostGroup.visible) return false;
        const still = reduced();
        const breath = still ? 1 : 0.82 + 0.18 * Math.sin(t * 0.004);
        let arriving = false;
        for (const p of this.ghostParts) {
            const k = p.appearAt ? Math.max(0, Math.min(1, (t - p.appearAt) / 240)) : 1;
            if (k < 1) arriving = true;
            const e = 1 - Math.pow(1 - k, 3);
            p.group.visible = k > 0;
            p.group.position.y = (1 - e) * 0.25;
            for (const m of p.mats) m.opacity = p.base * breath * e;
        }
        return !still || arriving;
    }

    /** Camera distance at which the whole room (its footprint, walls standing) fills the view with a margin. */
    private fitRadius(): number {
        const r = this.input?.room;
        if (!r) return 25;
        const halfV = THREE.MathUtils.degToRad(this.camera.fov / 2);
        const halfH = Math.atan(Math.tan(halfV) * this.camera.aspect);
        const reach = Math.hypot(r.size.w, r.size.h) / 2 + 0.6;
        return Math.max(8, (reach * 1.08) / Math.tan(Math.min(halfV, halfH * 1.15)));
    }

    setInsets(px: { top?: number; right?: number; bottom?: number; left?: number }): void {
        const next = { top: Math.max(0, px.top ?? 0), right: Math.max(0, px.right ?? 0), bottom: Math.max(0, px.bottom ?? 0), left: Math.max(0, px.left ?? 0) };
        const sides = ["top", "right", "bottom", "left"] as const;
        if (sides.every((k) => Math.abs(next[k] - this.inset[k]) < 4)) return;
        this.inset = next;
        if (reduced()) this.insetNow = { ...next };
        this.kick();
    }

    turn(dir: 1 | -1): void {
        this.azGoal += (dir * Math.PI) / 2;
        lastAz = this.azGoal;
        if (reduced()) this.az = this.azGoal;
        this.kick();
    }

    private zoomed = false;
    zoom(factor: number): void {
        this.zoomed = true;
        this.radius = Math.min(80, Math.max(6, this.radius * factor));
        this.dirty = true;
        this.kick();
    }

    /** A just-placed object settles into place (skipped with reduced motion). */
    settle(index: number): void {
        if (reduced()) return;
        requestAnimationFrame(() => {
            const g = this.byIndex.get(index);
            if (g) this.settling.push({ g, t0: performance.now() });
            this.kick();
        });
    }

    /** Client coordinates of a tile's centre on the floor (tests, tags). */
    tileToClient(x: number, y: number, height = 0): { cx: number; cy: number } {
        const v = new THREE.Vector3(x + 0.5, this.tileY(x, y) + height, -(y + 0.5)).project(this.camera);
        const r = this.canvas.getBoundingClientRect();
        return { cx: r.left + ((v.x + 1) / 2) * r.width, cy: r.top + ((1 - v.y) / 2) * r.height };
    }

    /* ------------------------------------------------------------------------------------------- build */

    private entry(key: string, meshes: Map<string, LibraryMeshEntry> | undefined = this.input?.meshes): LibraryMeshEntry | undefined {
        return meshes?.get(key);
    }

    /** One placement's meshes (both halves of a corner), positioned; `ghost` swaps in the given materials. */
    private placementGroup(
        p: Placement,
        lib: Library,
        materials: THREE.Material | THREE.Material[] = this.mats,
        meshes?: Map<string, LibraryMeshEntry>,
    ): { group: THREE.Group; parts: Array<{ obj: THREE.Object3D; edge: number; decor: boolean }> } | null {
        const e = this.entry(p.object, meshes ?? this.input?.meshes);
        const o = byKey(lib).get(p.object);
        if (!e || !o) return null;
        const shape = shapeOf(p, lib);
        const group = new THREE.Group();
        const parts: Array<{ obj: THREE.Object3D; edge: number; decor: boolean }> = [];
        const rot = p.rot & 3;
        if (shape === Shape.WALL_CORNER) {
            const a = new THREE.Mesh(lit(e, rot, { corner: true, mirror: true }), materials);
            const b = new THREE.Mesh(lit(e, (rot + 1) & 3, { corner: true }), materials);
            group.add(a, b);
            parts.push({ obj: a, edge: rot, decor: false }, { obj: b, edge: (rot + 1) & 3, decor: false });
        } else {
            const m = new THREE.Mesh(lit(e, rot), materials);
            group.add(m);
            if (isWallShape(shape) || isDecorationShape(shape)) parts.push({ obj: m, edge: rot, decor: isDecorationShape(shape) });
        }
        if (shape === Shape.NORMAL) {
            const { w, h } = footprintOf(o, p.rot);
            group.position.set(p.x + w / 2, this.groundY(p.x + w / 2, p.y + h / 2), -(p.y + h / 2));
        } else group.position.set(p.x + 0.5, this.groundY(p.x + 0.5, p.y + 0.5), -(p.y + 0.5));
        return { group, parts };
    }

    private rebuild(): void {
        const input = this.input!;
        const { room, lib } = input;
        this.built = { room, meshes: input.meshes };
        this.corners = new Map(Object.entries(room.heights ?? {}).map(([k, v]) => [k, (v * HEIGHT_UNIT) / 128]));
        this.placementsGroup.clear();
        this.parts = [];
        this.byIndex.clear();
        // the cutaway (near walls drop to a stub) is for rooms with walls; an open room's fences stay standing
        const cut = !room.outdoor && !isOpenAir(room);
        const perimeter = (x: number, y: number, edge: number) => cut && ((edge === 0 && x === 0) || (edge === 1 && y === room.size.h - 1) || (edge === 2 && x === room.size.w - 1) || (edge === 3 && y === 0));
        const add = (p: Placement, index: number | null) => {
            const built = this.placementGroup(p, lib);
            if (!built) return;
            built.group.userData = index === null ? { shell: true } : { index };
            this.placementsGroup.add(built.group);
            if (index !== null) this.byIndex.set(index, built.group);
            for (const part of built.parts) this.parts.push({ obj: part.obj, edge: part.edge, decor: part.decor, perimeter: perimeter(p.x, p.y, part.edge) });
        };
        for (const p of impliedShell(room, lib)) add(p, null);
        room.placements.forEach((p, i) => add(p, i));
        // floor. An outdoor room: its sky, its light over everything, its ground underlay running out to the
        // horizon, and the floor as a height field (blended ground, hard-edged surfaces, slopes). An open room
        // without `outdoor` keeps the editor's plain sky. Indoors: the dusk.
        this.floorGroup.clear();
        this.paintGroup.clear();
        this.terrain?.geometry.dispose();
        this.terrain = null;
        const floorRgb = (k: string) => lib.floors.find((f) => f.key === k)?.rgb ?? UNKNOWN_FLOOR;
        const open = isOpenAir(room);
        const od = room.outdoor;
        const tint = od ? LIGHT_TINT[od.light ?? "day"] : 0xffffff;
        for (const m of this.mats) m.color.setHex(tint);
        const skyHex = od?.sky && /^#[0-9a-f]{6}$/i.test(od.sky) ? parseInt(od.sky.slice(1), 16) : SKY;
        const back = od ? mul(skyHex, tint) : open ? SKY : DUSK;
        this.scene.background = new THREE.Color(back);
        this.scene.fog = new THREE.Fog(back, od || open ? 30 : 40, od || open ? 80 : 90);
        const ground = this.groundKey(room, lib);
        this.groundMat.color.setHex(od ? mul(darken(floorRgb(ground), 0.92), tint) : open ? darken(floorRgb(room.floor.default), 0.72) : GROUND);
        if (od || this.corners.size) {
            this.terrain = this.buildTerrain(room, lib, ground, tint);
            this.floorGroup.add(this.terrain);
        } else {
            const floor = new THREE.Mesh(new THREE.PlaneGeometry(room.size.w, room.size.h), new THREE.MeshBasicMaterial({ color: floorRgb(room.floor.default) }));
            floor.rotation.x = -Math.PI / 2;
            floor.position.set(room.size.w / 2, 0, -room.size.h / 2);
            this.floorGroup.add(floor);
            for (const [k, f] of Object.entries(room.floor.tiles ?? {})) this.paintTile(k, floorRgb(f), this.paintGroup);
        }
        this.drawVista(room, lib, back, tint);
        // grid (draped over the terrain)
        const pts: number[] = [];
        for (let i = 0; i <= room.size.w; i++) for (let j = 0; j < room.size.h; j++) pts.push(i, this.cornerY(i, j) + 0.004, -j, i, this.cornerY(i, j + 1) + 0.004, -(j + 1));
        for (let j = 0; j <= room.size.h; j++) for (let i = 0; i < room.size.w; i++) pts.push(i, this.cornerY(i, j) + 0.004, -j, i + 1, this.cornerY(i + 1, j) + 0.004, -j);
        const gg = new THREE.BufferGeometry();
        gg.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
        if (this.grid) this.world.remove(this.grid);
        this.grid = new THREE.LineSegments(gg, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.08 }));
        this.world.add(this.grid);
        // arrival point
        this.spawn.clear();
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.34, 32), new THREE.MeshBasicMaterial({ color: OK, transparent: true, opacity: 0.9, depthWrite: false }));
        ring.rotation.x = -Math.PI / 2;
        const arrowShape = new THREE.Shape([new THREE.Vector2(0, 0.5), new THREE.Vector2(-0.12, 0.36), new THREE.Vector2(0.12, 0.36)]);
        const arrow = new THREE.Mesh(new THREE.ShapeGeometry(arrowShape), new THREE.MeshBasicMaterial({ color: OK, depthWrite: false }));
        arrow.rotation.x = -Math.PI / 2;
        const turn = new THREE.Group();
        turn.add(arrow);
        turn.rotation.y = ARROW[room.spawn.facing];
        this.spawn.add(ring, turn);
        this.spawn.position.set(room.spawn.x + 0.5, this.tileY(room.spawn.x, room.spawn.y) + 0.012, -(room.spawn.y + 0.5));
        // doors (exits): a green chevron on the floor pointing out through the wall
        this.exits.clear();
        for (const ex of room.exits) {
            const g = new THREE.Group();
            const chev = new THREE.Shape([new THREE.Vector2(-0.22, 0.05), new THREE.Vector2(0, 0.3), new THREE.Vector2(0.22, 0.05), new THREE.Vector2(0.22, -0.08), new THREE.Vector2(0, 0.16), new THREE.Vector2(-0.22, -0.08)]);
            const m = new THREE.Mesh(new THREE.ShapeGeometry(chev), new THREE.MeshBasicMaterial({ color: 0x3cb36f, transparent: true, opacity: 0.85, depthWrite: false }));
            m.rotation.x = -Math.PI / 2;
            g.add(m);
            g.rotation.y = ARROW[ex.facing];
            g.position.set(ex.x + 0.5, this.tileY(ex.x, ex.y) + 0.014, -(ex.y + 0.5));
            this.exits.add(g);
        }
        this.applyVisibility();
        this.drawTints();
    }

    private paintTile(k: string, rgb: number, into: THREE.Group, opacity = 1): void {
        const [x, y] = k.split(",").map(Number);
        const m = new THREE.Mesh(this.tileGeometry(x, y), new THREE.MeshBasicMaterial({ color: rgb, transparent: opacity < 1, opacity, depthWrite: false }));
        m.position.y = this.terrain ? 0.012 : 0.002;
        into.add(m);
    }

    /* ------------------------------------------------------------------------------------------- vista */

    /** How far round the room the stage draws the vista (the game draws it to its fog, 40 tiles). */
    static readonly VISTA_RING = 18;

    /**
     * An exterior room's vista (ADR 0016), ghosted: the generated ground and scenery round the playable area,
     * washed toward the sky and faded by the scene's fog, never picked or edited. Rebuilt only when what the
     * vista reads changes (size, edge floors and heights, exits, the vista itself).
     */
    private drawVista(room: Room, lib: Library, back: number, tint: number): void {
        const v = vistaOf(room, lib);
        const key = v ? `${room.slug}|${JSON.stringify([room.size, room.vista, room.floor, room.heights, room.exits.map((e) => [e.x, e.y]), tint, back])}` : "";
        if (key === this.vistaKey && this.input?.meshes === this.vistaMeshes) {
            this.vista = v;
            return;
        }
        this.vistaKey = key;
        this.vistaMeshes = this.input?.meshes ?? null;
        this.vista = v;
        for (const c of this.vistaGroup.children) c.traverse((o) => (o as THREE.Mesh).geometry?.dispose?.());
        this.vistaGroup.clear();
        if (!v) return;
        const R = StageScene.VISTA_RING;
        const floors = new Map(lib.floors.map((f) => [f.key, f]));
        const tileAt = (lx: number, ly: number) => v.tiles[(lx + v.roomX) * BLOCK + ly + v.roomY];
        // corner height in tiles: a vista tile's own, else (inside the room) the room's
        const corner = (lx: number, ly: number): number => {
            const t = tileAt(lx, ly);
            return t ? (t.height * HEIGHT_UNIT) / 128 : this.cornerY(lx, ly);
        };
        const wash = (rgb: number, k: number): [number, number, number] => {
            const c = [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255].map((x, i) => x * (((tint >> (16 - 8 * i)) & 255) / 255));
            const b = [(back >> 16) & 255, (back >> 8) & 255, back & 255];
            return [0, 1, 2].map((i) => (c[i] + (b[i] - c[i]) * k) / 255) as [number, number, number];
        };
        const pos: number[] = [], col: number[] = [], idx: number[] = [];
        for (let ly = -R; ly < v.h + R; ly++) {
            for (let lx = -R; lx < v.w + R; lx++) {
                const t = tileAt(lx, ly);
                if (!t) continue;
                const d = Math.max(-lx, lx - (v.w - 1), -ly, ly - (v.h - 1));
                const f = floors.get(t.over ?? t.under);
                const k = 0.28 + 0.5 * Math.min(1, d / R);
                const c = wash(f?.rgb ?? UNKNOWN_FLOOR, k);
                const base = pos.length / 3;
                for (const [cx, cy] of [[lx, ly], [lx + 1, ly], [lx + 1, ly + 1], [lx, ly + 1]] as Array<[number, number]>) {
                    pos.push(cx, corner(cx, cy) - 0.004, -cy);
                    col.push(...c);
                }
                idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
            }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
        geo.setIndex(idx);
        geo.computeBoundingSphere();
        const ground = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
        ground.userData.vista = true;
        this.vistaGroup.add(ground);
        // scenery: the library's models, washed and translucent
        const mat = new THREE.MeshBasicMaterial({ vertexColors: true, color: mul(0xd2dbe2, tint), transparent: true, opacity: 0.55, depthWrite: false });
        let n = 0;
        for (const l of v.locs) {
            const lx = l.x - v.roomX, ly = l.y - v.roomY;
            if (lx < -R || ly < -R || lx >= v.w + R || ly >= v.h + R) continue;
            const built = this.placementGroup({ object: l.object, x: lx, y: ly, rot: l.rot, shape: l.shape }, lib, [mat, mat]);
            if (!built) continue;
            const o = byKey(lib).get(l.object);
            const fw = o ? footprintOf(o, l.rot).w : 1, fh = o ? footprintOf(o, l.rot).h : 1;
            built.group.position.y = corner(Math.floor(lx + fw / 2), Math.floor(ly + fh / 2));
            built.group.userData = { vista: true };
            this.vistaGroup.add(built.group);
            if (++n >= 1600) break;
        }
    }

    /** The band a floor or height stroke past the edge can grow the room into: one step on each side, under the ceiling. */
    private growHint(room: Room): THREE.Group {
        const cap = sizeCeiling(room);
        const ex = Math.min(GROW_STEP, cap - room.size.w), ey = Math.min(GROW_STEP, cap - room.size.h);
        const g = new THREE.Group();
        // a dashed outline: SW, SE, NE, NW (z is -north in the stage)
        const pts = [-ex, 0.02, ey, room.size.w + ex, 0.02, ey, room.size.w + ex, 0.02, -(room.size.h + ey), -ex, 0.02, -(room.size.h + ey)];
        const seg = [0, 1, 1, 2, 2, 3, 3, 0].flatMap((i) => [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]]);
        const lg = new THREE.BufferGeometry();
        lg.setAttribute("position", new THREE.Float32BufferAttribute(seg, 3));
        const line = new THREE.LineSegments(lg, new THREE.LineDashedMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, dashSize: 0.3, gapSize: 0.2 }));
        line.computeLineDistances();
        g.add(line);
        return g;
    }

    /* ----------------------------------------------------------------------------------------- terrain */

    /** Height of a tile corner in tiles (the SW corner of tile (x, y); absent and outside the room: 0). */
    private cornerY(x: number, y: number): number {
        return this.corners.get(tileKey(x, y)) ?? 0;
    }

    /** The ground's height at a point in tile coordinates (bilinear between the four corners, as the client slopes a tile). */
    private groundY(fx: number, fy: number): number {
        if (!this.corners.size) return 0;
        const x = Math.floor(fx), y = Math.floor(fy), u = fx - x, v = fy - y;
        const a = this.cornerY(x, y), b = this.cornerY(x + 1, y), c = this.cornerY(x, y + 1), d = this.cornerY(x + 1, y + 1);
        return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
    }

    private tileY(x: number, y: number): number {
        return this.groundY(x + 0.5, y + 0.5);
    }

    /** A 1 x 1 tile quad that follows the terrain (local to the world, y up). */
    private tileGeometry(x: number, y: number): THREE.BufferGeometry {
        const g = new THREE.BufferGeometry();
        const v = [x, this.cornerY(x, y), -y, x + 1, this.cornerY(x + 1, y), -y, x + 1, this.cornerY(x + 1, y + 1), -(y + 1), x, this.cornerY(x, y + 1), -(y + 1)];
        g.setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
        g.setIndex([0, 1, 2, 0, 2, 3]);
        return g;
    }

    /** The underlay an outdoor room's ground is; indoors the default floor. */
    private groundKey(room: Room, lib: Library): string {
        return groundOf(room, Object.fromEntries(lib.floors.map((f) => [f.key, f]))) ?? room.floor.default;
    }

    /**
     * The floor as one mesh: a quad per tile on its four corner heights. Overlay tiles (carpet, cobble, path,
     * water) are flat colour with hard edges; underlay tiles (meadow, dirt, mud, sand) take at each corner the
     * average of the underlays round it, the editor's cheap version of the client's underlay blend, so a
     * dirt patch fades into the meadow. A little slope shading makes heights read.
     */
    private buildTerrain(room: Room, lib: Library, ground: string, tint: number): THREE.Mesh {
        const kind = new Map(lib.floors.map((f) => [f.key, f]));
        const { w, h } = room.size;
        const floorOf = (x: number, y: number): string => room.floor.tiles?.[tileKey(x, y)] ?? room.floor.default;
        const under = (x: number, y: number): number => {
            if (x < 0 || y < 0 || x >= w || y >= h) return kind.get(ground)?.rgb ?? UNKNOWN_FLOOR;
            const f = kind.get(floorOf(x, y));
            return f?.kind === "underlay" ? f.rgb : (kind.get(ground)?.rgb ?? UNKNOWN_FLOOR);
        };
        const blend = (cx: number, cy: number): [number, number, number] => {
            let r = 0, g = 0, b = 0;
            for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
                const c = under(cx + dx, cy + dy);
                r += (c >> 16) & 255;
                g += (c >> 8) & 255;
                b += c & 255;
            }
            return [r / 4, g / 4, b / 4];
        };
        const tr = ((tint >> 16) & 255) / 255, tg = ((tint >> 8) & 255) / 255, tb = (tint & 255) / 255;
        const pos: number[] = [], col: number[] = [], idx: number[] = [];
        const light = new THREE.Vector3(-0.45, 1, 0.35).normalize();
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const corners: Array<[number, number]> = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
                const ys = corners.map(([cx, cy]) => this.cornerY(cx, cy));
                // slope shade from the tile's normal
                const n = new THREE.Vector3(ys[0] - ys[1] + ys[3] - ys[2], 2, -(ys[0] - ys[3] + ys[1] - ys[2])).normalize();
                const shade = 0.82 + 0.18 * Math.max(0, n.dot(light));
                const f = kind.get(floorOf(x, y));
                const base = pos.length / 3;
                corners.forEach(([cx, cy], k) => {
                    pos.push(cx, ys[k], -cy);
                    let r: number, g: number, b: number;
                    if (f && f.kind === "overlay") [r, g, b] = [(f.rgb >> 16) & 255, (f.rgb >> 8) & 255, f.rgb & 255];
                    else [r, g, b] = blend(cx, cy);
                    col.push((r / 255) * shade * tr, (g / 255) * shade * tg, (b / 255) * shade * tb);
                });
                idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
            }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
        geo.setIndex(idx);
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
        mesh.userData.terrain = true;
        return mesh;
    }

    private applyVisibility(): void {
        const i = this.input;
        if (this.grid) this.grid.visible = !!i && i.editable && i.grid;
        this.spawn.visible = !!i?.editable;
        this.exits.visible = !!i?.editable;
        this.dirty = true;
    }

    private drawTints(): void {
        this.tintGroup.clear();
        const i = this.input;
        if (!i || !i.editable) return;
        for (const k of i.unreachable) this.tintTile(k, BAD, 0.14);
        // water and other floors no one walks on: a faint hatch of red so the walk check reads on the stage
        const noWalk = new Set(i.lib.floors.filter((f) => f.blocked).map((f) => f.key));
        if (noWalk.size) for (const [k, f] of Object.entries(i.room.floor.tiles ?? {})) if (noWalk.has(f)) this.tintTile(k, 0xbfe3ff, 0.16);
        for (const t of i.trail) this.tintTile(tileKey(t.x, t.y), new THREE.Color(t.colour).getHex(), 0.38 * t.intensity);
    }

    private tintTile(k: string, color: number, opacity: number): void {
        const [x, y] = k.split(",").map(Number);
        const m = new THREE.Mesh(this.tileGeometry(x, y), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
        m.position.y = 0.016;
        this.tintGroup.add(m);
    }

    /* ----------------------------------------------------------------------------------------- overlay */

    private footprint(tiles: Array<{ x: number; y: number }>, color: number, fill = 0.18): THREE.Group {
        const g = new THREE.Group();
        const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: fill, depthWrite: false });
        const line = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 });
        const set = new Set(tiles.map((t) => tileKey(t.x, t.y)));
        const segs: number[] = [];
        const cy = (x: number, y: number) => this.cornerY(x, y) + 0.024;
        for (const t of tiles) {
            const m = new THREE.Mesh(this.tileGeometry(t.x, t.y), mat);
            m.position.y = 0.02;
            g.add(m);
            // outline only on the footprint's outer edges
            const y0 = -t.y, y1 = -(t.y + 1);
            if (!set.has(tileKey(t.x - 1, t.y))) segs.push(t.x, cy(t.x, t.y), y0, t.x, cy(t.x, t.y + 1), y1);
            if (!set.has(tileKey(t.x + 1, t.y))) segs.push(t.x + 1, cy(t.x + 1, t.y), y0, t.x + 1, cy(t.x + 1, t.y + 1), y1);
            if (!set.has(tileKey(t.x, t.y - 1))) segs.push(t.x, cy(t.x, t.y), y0, t.x + 1, cy(t.x + 1, t.y), y0);
            if (!set.has(tileKey(t.x, t.y + 1))) segs.push(t.x, cy(t.x, t.y + 1), y1, t.x + 1, cy(t.x + 1, t.y + 1), y1);
        }
        const lg = new THREE.BufferGeometry();
        lg.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
        g.add(new THREE.LineSegments(lg, line));
        return g;
    }

    /** A thin bar along one edge of a tile (walls and wall decorations). */
    private edgeMark(x: number, y: number, edge: number, color: number, opacity = 0.6): THREE.Mesh {
        const t = 0.16;
        const [w, h, ox, oz] = ([[t, 1, t / 2, 0.5], [1, t, 0.5, 1 - t / 2], [t, 1, 1 - t / 2, 0.5], [1, t, 0.5, t / 2]] as const)[edge & 3];
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
        m.rotation.x = -Math.PI / 2;
        m.position.set(x + ox, this.tileY(x, y) + 0.016, -(y + oz));
        return m;
    }

    private markPlacement(p: Placement, lib: Library, color: number, fill = 0.18): THREE.Object3D {
        const shape = shapeOf(p, lib);
        if (shape === Shape.NORMAL || shape === Shape.FLOOR_DECORATION) return this.footprint(footprintTiles(p, lib), color, fill);
        const g = new THREE.Group();
        g.add(this.edgeMark(p.x, p.y, p.rot, color));
        if (shape === Shape.WALL_CORNER) g.add(this.edgeMark(p.x, p.y, (p.rot + 1) & 3, color));
        return g;
    }

    private ghost(p: Placement, lib: Library, ok: boolean): THREE.Object3D | null {
        const built = this.placementGroup(p, lib, ghostMaterials(ok ? 0xffffff : BAD, ok ? 0.78 : 0.6));
        return built?.group ?? null;
    }

    /** What the armed object would add at the hovered point: the placement(s), the op and whether it fits. */
    private armedAt(h: Hit, room: Room = this.input!.room): { placement: Placement; op: Op | null; ok: boolean; label: string } | null {
        const i = { ...this.input!, room };
        const key = i.armed ?? this.dropKey;
        if (!key) return null;
        const o = byKey(i.lib).get(key);
        if (!o) return null;
        const shape = defaultShape(o);
        const edge = nearestEdge(h.fx, h.fy);
        if (isWallShape(shape)) {
            const r = wallPlacement(i.room, i.lib, key, h.x, h.y, edge);
            if ("add" in r) {
                const ops: Op[] = [];
                if (r.remove !== undefined) ops.push({ type: "remove", index: r.remove });
                ops.push({ type: "place", placement: r.add });
                return { placement: r.add, op: ops.length === 1 ? ops[0] : { type: "batch", ops }, ok: true, label: `place ${o.name}` };
            }
            return { placement: { object: key, x: h.x, y: h.y, rot: rotOfEdge(edge) }, op: null, ok: false, label: r.message };
        }
        const p: Placement = { object: key, x: h.x, y: h.y, rot: isDecorationShape(shape) ? rotOfEdge(edge) : i.armedRot };
        const errs = placementProblems(i.room, i.lib, p).filter((q) => q.level === "error");
        return { placement: p, op: errs.length ? null : { type: "place", placement: p }, ok: !errs.length, label: errs[0]?.message ?? `place ${o.name}` };
    }

    private drawOverlay(): void {
        this.overlay.clear();
        for (const g of this.byIndex.values()) g.visible = true;
        const i = this.input;
        if (!i) return;
        const { room, lib } = i;
        const sel = i.selection;
        if (i.editable && sel?.kind === "placement" && room.placements[sel.index] && !(this.drag?.kind === "maybe" && this.drag.started)) this.overlay.add(this.markPlacement(room.placements[sel.index], lib, OK));
        if (i.editable && sel?.kind === "spawn") this.overlay.add(this.footprint([room.spawn], OK, 0.14));
        if (i.editable && sel?.kind === "exit" && room.exits[sel.index]) this.overlay.add(this.footprint([room.exits[sel.index]], OK, 0.14));
        if (!i.editable) return;
        const h = this.hoverHit;
        // dragging a placement: the ghost follows, the original hides
        if (this.drag?.kind === "maybe" && this.drag.started && this.drag.to) {
            const p = room.placements[this.drag.index];
            if (p) {
                const moved = { ...p, x: this.drag.to.x, y: this.drag.to.y };
                const ok = !placementProblems(room, lib, moved, this.drag.index).some((q) => q.level === "error");
                const orig = this.byIndex.get(this.drag.index);
                if (orig) orig.visible = false;
                const g = this.ghost(moved, lib, ok);
                if (g) this.overlay.add(g);
                this.overlay.add(this.markPlacement(moved, lib, ok ? OK : BAD, 0.2));
            }
            return;
        }
        if (this.drag?.kind === "paint") {
            const rgb = (k: string | null) => lib.floors.find((f) => f.key === (k ?? room.floor.default))?.rgb ?? UNKNOWN_FLOOR;
            for (const [k, f] of this.drag.tiles) this.paintTile(k, rgb(f), this.overlay);
            return;
        }
        if (this.drag?.kind === "height") {
            const c = this.drag.dir > 0 ? 0xe4c27b : 0x8fc7e8;
            this.overlay.add(this.footprint([...this.drag.tiles].map((k) => ({ x: Number(k.split(",")[0]), y: Number(k.split(",")[1]) })), c, 0.3));
            return;
        }
        if (!h || !canGrowTo(room, h.x, h.y)) return;
        const armed = i.armed || this.dropKey ? this.armedGrowing(h) : null;
        if (armed) {
            this.overlay.add(this.markPlacement(armed.at, lib, armed.ok ? OK : BAD, 0.2));
            const g = this.ghost(armed.at, lib, armed.ok);
            if (g) this.overlay.add(g);
            return;
        }
        if (!inBounds(room, h.x, h.y)) {
            // past the edge: the tile the room would grow to, and the step it would grow by
            if (i.tool !== "floor" && i.tool !== "height") return;
            this.overlay.add(this.growHint(room));
        }
        const color = i.tool === "floor" ? (lib.floors.find((f) => f.key === i.floorKey)?.rgb ?? 0xffffff) : 0xffffff;
        if (i.tool === "floor") this.paintTile(tileKey(h.x, h.y), color, this.overlay, 0.7);
        if (i.tool === "exit" && !isShellTile(room, h.x, h.y)) {
            this.overlay.add(this.footprint([h], BAD, 0.12));
            return;
        }
        const hov = this.footprint([h], i.tool === "spawn" || i.tool === "exit" ? OK : i.tool === "height" ? 0xe4c27b : 0xffffff, i.tool === "select" ? 0.05 : 0.1);
        this.overlay.add(hov);
    }

    /* ------------------------------------------------------------------------------------------- tags */

    private drawTags(): void {
        const peers = this.input?.editable ? this.input.peers : [];
        const seen = new Set<string>();
        for (const p of peers) {
            seen.add(p.key);
            let el = this.tagEls.get(p.key);
            if (!el) {
                el = document.createElement("div");
                el.className = "peer-tag";
                this.labels.append(el);
                this.tagEls.set(p.key, el);
            }
            el.textContent = p.label;
            el.style.background = p.colour;
            el.style.opacity = String(p.alpha);
            el.dataset.x = String(p.x);
            el.dataset.y = String(p.y);
        }
        for (const [k, el] of this.tagEls) if (!seen.has(k)) {
            el.remove();
            this.tagEls.delete(k);
        }
    }

    private placeTags(): void {
        const r = this.canvas.getBoundingClientRect();
        for (const el of this.tagEls.values()) {
            const v = new THREE.Vector3(Number(el.dataset.x) + 0.5, 1.5, -(Number(el.dataset.y) + 0.5)).project(this.camera);
            el.style.transform = `translate(${((v.x + 1) / 2) * r.width}px, ${((1 - v.y) / 2) * r.height}px) translate(-50%, -100%)`;
        }
    }

    /* ------------------------------------------------------------------------------------------ frame */

    private resize(): void {
        const el = this.canvas.parentElement ?? this.canvas;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        this.renderer.setSize(r.width, r.height, false);
        this.camera.aspect = r.width / r.height;
        this.camera.fov = this.camera.aspect < 0.9 ? 44 : 30;
        this.camera.updateProjectionMatrix();
        if (!this.zoomed) this.radius = this.fitRadius();
        this.dirty = true;
        this.kick();
    }

    private kick(): void {
        if (!this.raf && !this.disposed) this.raf = requestAnimationFrame(this.frame);
    }

    private frame = (t: number): void => {
        this.raf = 0;
        if (this.disposed) return;
        const moving = Math.abs(this.azGoal - this.az) > 1e-4;
        if (moving) this.az += (this.azGoal - this.az) * 0.18;
        else this.az = this.azGoal;
        let settling = false;
        this.settling = this.settling.filter(({ g, t0 }) => {
            const k = Math.min(1, (t - t0) / 260);
            const e = 1 - Math.pow(1 - k, 3);
            g.scale.y = 0.82 + 0.18 * e;
            g.position.y = (1 - e) * 0.12;
            settling = settling || k < 1;
            return k < 1;
        });
        const breathing = this.animateGhosts(t);
        let insetting = false;
        for (const k of ["top", "right", "bottom", "left"] as const) {
            const d = this.inset[k] - this.insetNow[k];
            if (Math.abs(d) > 0.5) insetting = true;
            this.insetNow[k] = Math.abs(d) > 0.5 ? this.insetNow[k] + d * 0.2 : this.inset[k];
        }
        if (this.dirty || moving || settling || breathing || insetting) {
            this.place();
            this.renderer.render(this.scene, this.camera);
            this.placeTags();
            this.dirty = false;
        }
        if (moving || settling || breathing || insetting) this.kick();
    };

    private place(): void {
        const p = POLAR;
        const h = this.renderer.domElement.height / this.renderer.getPixelRatio();
        const w = this.renderer.domElement.width / this.renderer.getPixelRatio();
        // draw the room smaller (zoom, so the fog stays where it was) and centred in the part left uncovered: only
        // as much smaller as the uncovered part needs, in whichever direction the room is tight
        const n = this.insetNow;
        const fy = h > 0 ? Math.max(0.45, 1 - (n.top + n.bottom) / h) : 1;
        const fx = w > 0 ? Math.max(0.45, 1 - (n.left + n.right) / w) : 1;
        const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
        const tanH = Math.tan(Math.atan(tanV * this.camera.aspect) * 1.15);
        const fit = Math.min(tanV, tanH);
        const zoom = Math.max(0.45, Math.min(1, (tanV * fy) / fit, (tanH * fx) / fit));
        if (this.camera.zoom !== zoom) {
            this.camera.zoom = zoom;
            this.camera.updateProjectionMatrix();
        }
        const ox = (n.right - n.left) / 2, oy = (n.bottom - n.top) / 2;
        if (Math.abs(ox) > 0.5 || Math.abs(oy) > 0.5) this.camera.setViewOffset(w, h, ox, oy, w, h);
        else if (this.camera.view?.enabled) this.camera.clearViewOffset();
        const radius = this.radius;
        // open rooms: the fog starts past the room and closes at the horizon, whatever the zoom
        const fog = this.scene.fog as THREE.Fog | null;
        if (fog && this.input && (this.input.room.outdoor || isOpenAir(this.input.room))) {
            fog.near = radius * 1.25;
            fog.far = radius * 3.2;
        }
        const t = new THREE.Vector3(this.target.x + Math.sin(this.az) * this.lead, this.target.y, this.target.z + Math.cos(this.az) * this.lead);
        this.camera.position.set(t.x + radius * Math.sin(p) * Math.sin(this.az), t.y + radius * Math.cos(p), t.z + radius * Math.sin(p) * Math.cos(this.az));
        this.camera.lookAt(t);
        // cutaway: perimeter walls between the camera and the room drop to a stub; their decorations hide
        const dx = Math.sin(this.az), dz = Math.cos(this.az);
        for (const part of this.parts) {
            if (!part.perimeter) continue;
            const [ox, oz] = EDGE_OUT[part.edge];
            const near = ox * dx + oz * dz > 0.25;
            part.obj.scale.y = near && !part.decor ? 0.1 : 1;
            part.obj.visible = !(near && part.decor);
        }
    }

    /* ------------------------------------------------------------------------------------------ input */

    private setRay(e: { clientX: number; clientY: number }): void {
        const r = this.canvas.getBoundingClientRect();
        this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        this.ray.setFromCamera(this.ndc, this.camera);
    }

    private tileHit(): Hit | null {
        if (this.terrain && this.corners.size) {
            const hit = this.ray.intersectObject(this.terrain, false)[0];
            if (hit) {
                const X = hit.point.x, N = -hit.point.z;
                const x = Math.floor(X), y = Math.floor(N);
                return { x, y, fx: X - x, fy: 1 - (N - y) };
            }
        }
        const o = this.ray.ray.origin, d = this.ray.ray.direction;
        if (Math.abs(d.y) < 1e-6) return null;
        const t = -o.y / d.y;
        if (t < 0) return null;
        const X = o.x + d.x * t, N = -(o.z + d.z * t);
        const x = Math.floor(X), y = Math.floor(N);
        return { x, y, fx: X - x, fy: 1 - (N - y) };
    }

    private objectHit(): number | null {
        const hits = this.ray.intersectObject(this.placementsGroup, true);
        for (const h of hits) {
            let o: THREE.Object3D | null = h.object;
            if (!o.visible || o.scale.y < 0.5) continue;
            while (o && o.userData.index === undefined && !o.userData.shell) o = o.parent;
            if (!o || o.userData.shell) continue;
            return o.userData.index as number;
        }
        return null;
    }

    private onDown = (e: PointerEvent): void => {
        const i = this.input;
        if (!i) return;
        this.canvas.setPointerCapture(e.pointerId);
        this.setRay(e);
        if (e.button === 1 || e.button === 2) {
            this.drag = { kind: "pan", sx: e.clientX, sy: e.clientY, target: this.target.clone() };
            return;
        }
        if (e.button !== 0 || !i.editable) return;
        const h = this.tileHit();
        if (i.armed) {
            // placed on pointerup, unless the press is on a movable object the armed one can't go on: that
            // one is picked up to move (so a piece just placed can be dragged without Esc first)
            const idx = this.objectHit();
            const p = idx === null ? undefined : i.room.placements[idx];
            if (idx === null || !p || !h || shapeOf(p, i.lib) !== Shape.NORMAL || this.armedGrowing(h)?.op) return;
            this.input = { ...i, armed: null };
            this.host.disarm();
            this.host.select({ kind: "placement", index: idx });
            this.drag = { kind: "maybe", index: idx, sx: e.clientX, sy: e.clientY, grab: { x: h.x - p.x, y: h.y - p.y }, started: false, to: null };
            return;
        }
        if (i.tool === "floor") {
            if (!h || !canGrowTo(i.room, h.x, h.y)) return;
            this.drag = { kind: "paint", tiles: new Map([[tileKey(h.x, h.y), e.altKey ? null : i.floorKey]]), erase: e.altKey };
            this.drawOverlay();
            this.dirty = true;
            this.kick();
            return;
        }
        if (i.tool === "height") {
            if (!h || !canGrowTo(i.room, h.x, h.y)) return;
            this.drag = { kind: "height", tiles: new Set([tileKey(h.x, h.y)]), dir: e.altKey || e.shiftKey ? -1 : 1 };
            this.drawOverlay();
            this.dirty = true;
            this.kick();
            return;
        }
        if (i.tool === "select") {
            const idx = this.objectHit();
            if (idx !== null) {
                this.host.select({ kind: "placement", index: idx });
                const p = i.room.placements[idx];
                if (p && shapeOf(p, i.lib) === Shape.NORMAL && h) this.drag = { kind: "maybe", index: idx, sx: e.clientX, sy: e.clientY, grab: { x: h.x - p.x, y: h.y - p.y }, started: false, to: null };
                return;
            }
            if (h && inBounds(i.room, h.x, h.y)) {
                const ex = i.room.exits.findIndex((x) => x.x === h.x && x.y === h.y);
                if (ex >= 0) return this.host.select({ kind: "exit", index: ex });
                if (i.room.spawn.x === h.x && i.room.spawn.y === h.y) return this.host.select({ kind: "spawn" });
            }
            this.host.select(null);
        }
    };

    private onMove = (e: PointerEvent): void => {
        const i = this.input;
        if (!i) return;
        if (this.drag?.kind === "pan") {
            const s = this.radius / 900;
            const dx = (e.clientX - this.drag.sx) * s, dy = (e.clientY - this.drag.sy) * s;
            const c = Math.cos(this.az), sn = Math.sin(this.az);
            this.target.set(this.drag.target.x - dx * c - dy * sn * 1.4, this.target.y, this.drag.target.z + dx * sn - dy * c * 1.4);
            this.dirty = true;
            this.kick();
            return;
        }
        this.setRay(e);
        const h = this.tileHit();
        // painting, the height brush and an armed object may reach a step past the edge: the room grows to it
        const grows = i.editable && (i.tool === "floor" || i.tool === "height" || !!i.armed);
        const inside = h && (inBounds(i.room, h.x, h.y) || (grows && canGrowTo(i.room, h.x, h.y))) ? h : null;
        const changed = !!inside !== !!this.hoverHit || (inside && this.hoverHit && (inside.x !== this.hoverHit.x || inside.y !== this.hoverHit.y || (i.armed && nearestEdge(inside.fx, inside.fy) !== nearestEdge(this.hoverHit.fx, this.hoverHit.fy))));
        this.hoverHit = inside;
        if (changed) this.host.hover(inside ? { x: inside.x, y: inside.y } : null);
        if (this.drag?.kind === "maybe") {
            if (!this.drag.started && Math.hypot(e.clientX - this.drag.sx, e.clientY - this.drag.sy) > 4) this.drag.started = true;
            if (this.drag.started && h) this.drag.to = { x: h.x - this.drag.grab.x, y: h.y - this.drag.grab.y };
            this.drawOverlay();
            this.dirty = true;
            this.kick();
            this.canvas.style.cursor = "grabbing";
            return;
        }
        if (this.drag?.kind === "paint" && inside) {
            const k = tileKey(inside.x, inside.y);
            if (!this.drag.tiles.has(k)) this.drag.tiles.set(k, this.drag.erase ? null : i.floorKey);
        }
        if (this.drag?.kind === "height" && inside) this.drag.tiles.add(tileKey(inside.x, inside.y));
        if (changed || this.drag) {
            this.drawOverlay();
            this.dirty = true;
            this.kick();
        }
        if (i.editable) this.canvas.style.cursor = i.armed ? "copy" : i.tool === "select" ? (this.objectHit() !== null ? "pointer" : "default") : "crosshair";
        else this.canvas.style.cursor = "default";
    };

    private onUp = (e: PointerEvent): void => {
        const i = this.input;
        const drag = this.drag;
        this.drag = null;
        if (!i) return;
        if (drag?.kind === "pan") return;
        if (drag?.kind === "maybe") {
            this.canvas.style.cursor = "pointer";
            if (drag.started && drag.to) {
                const p = i.room.placements[drag.index];
                if (p && (drag.to.x !== p.x || drag.to.y !== p.y)) {
                    const moved = { ...p, x: drag.to.x, y: drag.to.y };
                    const errs = placementProblems(i.room, i.lib, moved, drag.index).filter((q) => q.level === "error");
                    if (errs.length) this.host.toast("It doesn't fit there.");
                    else this.host.dispatch({ type: "move", index: drag.index, x: moved.x, y: moved.y }, `move ${byKey(i.lib).get(p.object)?.name ?? p.object}`);
                }
            }
            this.drawOverlay();
            this.dirty = true;
            this.kick();
            return;
        }
        if (drag?.kind === "paint") {
            const all = [...drag.tiles.entries()].map(([key, floor]) => ({ key, floor, ...xyOf(key) }));
            const op = grownEdit(i.room, i.lib, drag.erase ? [] : all, (grown, dx, dy) => {
                const tiles = all
                    .map((t) => ({ key: tileKey(t.x + dx, t.y + dy), floor: t.floor, x: t.x + dx, y: t.y + dy }))
                    .filter((t) => inBounds(grown, t.x, t.y) && (grown.floor.tiles?.[t.key] ?? null) !== t.floor)
                    .map(({ key, floor }) => ({ key, floor }));
                return tiles.length ? { type: "setFloor", tiles } : null;
            });
            const n = all.length;
            const grew = op?.type === "batch" && op.ops[0].type === "batch";
            if (op) this.host.dispatch(op, `${grew ? "grow the room and " : ""}${drag.erase ? "clear" : "paint"} ${n} floor tile${n > 1 ? "s" : ""}`);
            this.drawOverlay();
            this.dirty = true;
            this.kick();
            return;
        }
        if (drag?.kind === "height") {
            // the brush raises a tile's south-west corner, which is how the room file stores height
            const at = [...drag.tiles].map(xyOf);
            let count = 0;
            const op = grownEdit(i.room, i.lib, drag.dir > 0 ? at : [], (grown, dx, dy) => {
                const tiles = at
                    .map((t) => ({ x: t.x + dx, y: t.y + dy }))
                    .filter((t) => inBounds(grown, t.x, t.y))
                    .map((t) => {
                        const key = tileKey(t.x, t.y);
                        const cur = grown.heights?.[key] ?? 0;
                        const next = Math.max(0, Math.min(MAX_HEIGHT_STEP, cur + drag.dir * HEIGHT_STEP));
                        return { key, height: next === 0 ? null : next, changed: next !== cur };
                    })
                    .filter((t) => t.changed)
                    .map(({ key, height }) => ({ key, height }));
                count = tiles.length;
                return tiles.length ? { type: "setHeights", tiles } : null;
            });
            if (op) this.host.dispatch(op, `${op.type === "batch" && op.ops[0].type === "batch" ? "grow the room and " : ""}${drag.dir > 0 ? "raise" : "lower"} the ground on ${count} tile${count > 1 ? "s" : ""}`);
            else if (drag.dir < 0) this.host.toast("The ground is already flat there.");
            this.drawOverlay();
            this.dirty = true;
            this.kick();
            return;
        }
        if (e.button !== 0 || !i.editable) return;
        this.setRay(e);
        const h = this.tileHit();
        if (h && i.armed && canGrowTo(i.room, h.x, h.y)) return this.placeArmed(h);
        if (!h || !inBounds(i.room, h.x, h.y)) return;
        if (i.tool === "spawn") {
            if (solidTiles(i.room.placements, i.lib).has(tileKey(h.x, h.y)) || blockedTiles(i.room, i.lib).has(tileKey(h.x, h.y))) return this.host.toast("Players need a free tile to arrive on.");
            this.host.dispatch({ type: "setSpawn", spawn: { x: h.x, y: h.y, facing: i.room.spawn.facing } }, "move the arrival point");
            this.host.select({ kind: "spawn" });
            return;
        }
        if (i.tool === "exit") {
            const existing = i.room.exits.findIndex((x) => x.x === h.x && x.y === h.y);
            if (existing >= 0) return this.host.select({ kind: "exit", index: existing });
            if (!isShellTile(i.room, h.x, h.y)) return this.host.toast("Doors go in the outer wall: click a tile along the edge.");
            const edges = outwardEdges(i.room, h.x, h.y);
            const ne = nearestEdge(h.fx, h.fy);
            const edge: Edge = edges.length === 2 ? (edges.includes(ne) ? ne : edges[0]) : edges[0];
            const room = i.room;
            if (!i.doorTo) return this.host.toast("A door has to lead somewhere: make another room first, from the room menu.");
            this.host.dispatch({ type: "addExit", exit: { name: "the door", x: h.x, y: h.y, facing: FACING_OF_EDGE[edge], to: i.doorTo, back: `the ${room.name.replace(/^the\s+/i, "").toLowerCase()} door` } }, "add a door");
            this.host.select({ kind: "exit", index: room.exits.length });
        }
    };

    /**
     * The armed object at a hit, growing the room when the hit is past an edge (ADR 0016): the placement is
     * built against the grown room and the op is one batch (grow, place). `at` is the placement in the
     * current room's coordinates, for drawing the hover.
     */
    private armedGrowing(h: Hit): { placement: Placement; at: Placement; op: Op | null; ok: boolean; label: string } | null {
        const i = this.input!;
        if (inBounds(i.room, h.x, h.y)) {
            const a = this.armedAt(h);
            return a && { ...a, at: a.placement };
        }
        const key = i.armed ?? this.dropKey;
        const o = key ? byKey(i.lib).get(key) : undefined;
        if (!o) return null;
        const tiles = [{ x: h.x, y: h.y }, { x: h.x + Math.max(o.footprint.w, o.footprint.h) - 1, y: h.y + Math.max(o.footprint.w, o.footprint.h) - 1 }];
        let inner: ReturnType<StageScene["armedAt"]> = null;
        let shift = { dx: 0, dy: 0 };
        const op = grownEdit(i.room, i.lib, tiles, (grown, dx, dy) => {
            shift = { dx, dy };
            if (!inBounds(grown, h.x + dx, h.y + dy)) return null;
            inner = this.armedAt({ ...h, x: h.x + dx, y: h.y + dy }, grown);
            return inner?.op ?? null;
        });
        const a = inner as ReturnType<StageScene["armedAt"]>;
        if (!a) return { placement: { object: o.key, x: h.x, y: h.y, rot: i.armedRot }, at: { object: o.key, x: h.x, y: h.y, rot: i.armedRot }, op: null, ok: false, label: "The room can't grow that far." };
        return { ...a, op, ok: !!op && a.ok, at: { ...a.placement, x: a.placement.x - shift.dx, y: a.placement.y - shift.dy }, label: op ? `grow the room and ${a.label}` : a.label };
    }

    private placeArmed(h: Hit): void {
        const i = this.input!;
        const a = this.armedGrowing(h);
        if (!a) return;
        if (!a.op) {
            this.host.toast(/overlaps/.test(a.label) ? "Something solid is already there." : /leaves the room/.test(a.label) ? "That would stick out of the room." : a.label);
            return;
        }
        const before = i.room.placements.length;
        const flat = (op: Op): Op[] => (op.type === "batch" ? op.ops.flatMap(flat) : [op]);
        const removes = flat(a.op).filter((o) => o.type === "remove").length;
        this.host.dispatch(a.op, a.label);
        const index = before - removes;
        this.host.select({ kind: "placement", index });
        this.settle(index);
    }

    private onCancel = (): void => {
        this.drag = null;
        this.drawOverlay();
        this.dirty = true;
        this.kick();
    };

    private onLeave = (): void => {
        if (this.drag?.kind === "maybe" || this.drag?.kind === "paint" || this.drag?.kind === "height") return;
        this.hoverHit = null;
        this.host.hover(null);
        this.drawOverlay();
        this.dirty = true;
        this.kick();
    };

    private onWheel = (e: WheelEvent): void => {
        e.preventDefault();
        this.zoom(1 + Math.max(-0.5, Math.min(0.5, e.deltaY * 0.0012)));
    };

    /** Library drag and drop: the card's key arrives with `setDropKey` on dragstart. */
    setDropKey(key: string | null): void {
        this.dropKey = key;
    }

    private onDragOver = (e: DragEvent): void => {
        if (!this.dropKey) return;
        e.preventDefault();
        this.setRay(e);
        const h = this.tileHit();
        this.hoverHit = h && this.input && canGrowTo(this.input.room, h.x, h.y) ? h : null;
        this.drawOverlay();
        this.dirty = true;
        this.kick();
    };

    private onDrop = (e: DragEvent): void => {
        if (!this.dropKey || !this.input) return;
        e.preventDefault();
        this.setRay(e);
        const h = this.tileHit();
        const key = this.dropKey;
        if (h && canGrowTo(this.input.room, h.x, h.y)) {
            const saved = this.input.armed;
            this.input = { ...this.input, armed: key };
            this.placeArmed(h);
            this.input = { ...this.input, armed: saved };
        }
        this.dropKey = null;
        this.hoverHit = null;
        this.drawOverlay();
        this.dirty = true;
        this.kick();
    };

}
