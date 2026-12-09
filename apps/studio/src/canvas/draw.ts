// Top-down rendering of a room onto a 2D canvas: floor, grid, footprints with labels and front arrows,
// walls as edge segments (openings teal, doors dashed, decorations as ticks), the implied shell lighter,
// spawn, exits, specials, unreachable tiles, hover/selection/ghost. Pure functions of (room, library, view).

import { colourOf, isDecorationShape, isWallShape, OPENING_KEYS, Shape, type Library, type LibraryObject } from "../model/library.ts";
import { byKey, footprintTiles, frontOf, impliedShell, shapeOf, walkableOf, wallEdges, type Edge } from "../model/rules.ts";
import { tileKey, type Facing, type Placement, type Room } from "../model/room.ts";

export type View = { zoom: number; panX: number; panY: number; width: number; height: number };
export const BASE_TILE = 36;

export const tileSize = (v: View): number => BASE_TILE * v.zoom;

/** Screen position of the tile's north-west corner (y is flipped: tile row 0 is the south). */
export function tileToScreen(v: View, room: Room, x: number, y: number): { sx: number; sy: number } {
    const ts = tileSize(v);
    return { sx: v.panX + x * ts, sy: v.panY + (room.size.h - 1 - y) * ts };
}

export function screenToTile(v: View, room: Room, sx: number, sy: number): { x: number; y: number; fx: number; fy: number } {
    const ts = tileSize(v);
    const fx = (sx - v.panX) / ts, fy = (sy - v.panY) / ts;
    return { x: Math.floor(fx), y: room.size.h - 1 - Math.floor(fy), fx: fx - Math.floor(fx), fy: fy - Math.floor(fy) };
}

/** The edge of a tile nearest to a point inside it (fractions 0..1, fy from the north edge). */
export function nearestEdge(fx: number, fy: number): Edge {
    const d: Array<[Edge, number]> = [["W", fx], ["E", 1 - fx], ["N", fy], ["S", 1 - fy]];
    d.sort((a, b) => a[1] - b[1]);
    return d[0][0];
}

/** Fit the whole room in the viewport with a margin. */
export function fitView(room: Room, width: number, height: number): View {
    const margin = 48;
    const zoom = Math.max(0.2, Math.min((width - margin * 2) / (room.size.w * BASE_TILE), (height - margin * 2) / (room.size.h * BASE_TILE), 3));
    const ts = BASE_TILE * zoom;
    return { zoom, panX: (width - room.size.w * ts) / 2, panY: (height - room.size.h * ts) / 2, width, height };
}

const rgbCss = (rgb: number): string => `#${rgb.toString(16).padStart(6, "0")}`;

/** Another admin's hovered tile (colour hashed from the address; alpha fades with `lastSeen`). */
export type PeerMark = { x: number; y: number; label: string; colour: string; alpha: number };
/** A tile someone else touched recently; intensity 1 → 0 over the trail window. */
export type TrailMark = { x: number; y: number; colour: string; intensity: number };

export type Overlay = {
    hover?: { x: number; y: number } | null;
    selected?: { placement?: number; exit?: number; special?: string; spawn?: boolean };
    ghost?: Placement[] | null;
    ghostBad?: boolean;
    runTiles?: Array<{ x: number; y: number }> | null;
    unreachable?: Set<string>;
    problemTiles?: Set<string>;
    showLabels?: boolean;
    peers?: PeerMark[];
    trail?: TrailMark[];
};

/** `hsl(h s% l%)` or `#rrggbb` with an alpha. */
export function withAlpha(colour: string, a: number): string {
    if (colour.startsWith("hsl(")) return colour.replace(/\)$/, ` / ${a})`);
    return hexAlpha(colour, a);
}

export function draw(ctx: CanvasRenderingContext2D, room: Room, lib: Library, v: View, o: Overlay = {}): void {
    const ts = tileSize(v);
    const objs = byKey(lib);
    const floors = new Map(lib.floors.map((f) => [f.key, f]));
    ctx.save();
    ctx.clearRect(0, 0, v.width, v.height);
    ctx.fillStyle = "#15171b";
    ctx.fillRect(0, 0, v.width, v.height);

    // floor
    const defaultFloor = floors.get(room.floor.default);
    for (let y = 0; y < room.size.h; y++) {
        for (let x = 0; x < room.size.w; x++) {
            const key = room.floor.tiles?.[tileKey(x, y)];
            const f = key ? floors.get(key) : defaultFloor;
            const { sx, sy } = tileToScreen(v, room, x, y);
            ctx.fillStyle = f ? rgbCss(f.rgb) : "#5a3a3a";
            ctx.fillRect(sx, sy, ts, ts);
            if (key) {
                ctx.strokeStyle = "rgba(255,255,255,0.18)";
                ctx.setLineDash([3, 3]);
                ctx.strokeRect(sx + 2.5, sy + 2.5, ts - 5, ts - 5);
                ctx.setLineDash([]);
            }
        }
    }

    // unreachable
    if (o.unreachable?.size) {
        ctx.fillStyle = "rgba(220, 80, 60, 0.28)";
        for (const k of o.unreachable) {
            const [x, y] = k.split(",").map(Number);
            const { sx, sy } = tileToScreen(v, room, x, y);
            ctx.fillRect(sx, sy, ts, ts);
        }
    }

    // "edited by" trail: tiles others touched, tinted with their colour, fading with age
    if (o.trail?.length) {
        for (const t of o.trail) {
            if (t.intensity <= 0 || t.x < 0 || t.y < 0 || t.x >= room.size.w || t.y >= room.size.h) continue;
            const { sx, sy } = tileToScreen(v, room, t.x, t.y);
            ctx.fillStyle = withAlpha(t.colour, 0.08 + 0.42 * t.intensity);
            ctx.fillRect(sx, sy, ts, ts);
        }
    }

    // grid
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= room.size.w; x++) {
        const sx = Math.round(v.panX + x * ts) + 0.5;
        ctx.moveTo(sx, v.panY);
        ctx.lineTo(sx, v.panY + room.size.h * ts);
    }
    for (let y = 0; y <= room.size.h; y++) {
        const sy = Math.round(v.panY + y * ts) + 0.5;
        ctx.moveTo(v.panX, sy);
        ctx.lineTo(v.panX + room.size.w * ts, sy);
    }
    ctx.stroke();

    // coordinates along the edges
    if (ts >= 18) {
        ctx.fillStyle = "rgba(255,255,255,0.45)";
        ctx.font = `${Math.max(9, Math.min(12, ts / 3))}px ui-monospace, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let x = 0; x < room.size.w; x++) ctx.fillText(String(x), v.panX + x * ts + ts / 2, v.panY + room.size.h * ts + 10);
        ctx.textAlign = "right";
        for (let y = 0; y < room.size.h; y++) ctx.fillText(String(y), v.panX - 6, v.panY + (room.size.h - 1 - y) * ts + ts / 2);
    }

    // footprints
    const labels = o.showLabels ?? ts >= 22;
    room.placements.forEach((p, i) => {
        const obj = objs.get(p.object);
        const shape = shapeOf(p, lib);
        if (shape !== Shape.NORMAL && shape !== Shape.FLOOR_DECORATION) return;
        drawFootprint(ctx, room, v, p, obj, i === o.selected?.placement, labels, o.problemTiles);
    });

    // walls: implied shell first (lighter), then explicit pieces
    for (const p of impliedShell(room, lib)) drawEdgePiece(ctx, room, v, p, objs.get(p.object), lib, true, false);
    room.placements.forEach((p, i) => {
        const shape = shapeOf(p, lib);
        if (!isWallShape(shape) && !isDecorationShape(shape)) return;
        drawEdgePiece(ctx, room, v, p, objs.get(p.object), lib, false, i === o.selected?.placement);
    });

    // specials
    for (const [key, s] of Object.entries(room.specials)) {
        const sel = o.selected?.special === key;
        for (const t of [{ x: s.x, y: s.y }, ...(s.tiles ?? [])]) {
            const { sx, sy } = tileToScreen(v, room, t.x, t.y);
            ctx.beginPath();
            ctx.arc(sx + ts - ts * 0.2, sy + ts * 0.2, Math.max(3, ts * 0.12), 0, Math.PI * 2);
            ctx.fillStyle = sel ? "#ffe066" : "#e3b341";
            ctx.fill();
            ctx.strokeStyle = "#1b1b1b";
            ctx.lineWidth = 1;
            ctx.stroke();
        }
        if (labels) {
            const { sx, sy } = tileToScreen(v, room, s.x, s.y);
            ctx.fillStyle = sel ? "#ffe066" : "#e3b341";
            ctx.font = `bold ${Math.max(8, ts / 4)}px ui-sans-serif, system-ui`;
            ctx.textAlign = "right";
            ctx.textBaseline = "top";
            ctx.fillText(key, sx + ts - ts * 0.34, sy + 2);
        }
    }

    // exits
    room.exits.forEach((e, i) => {
        const { sx, sy } = tileToScreen(v, room, e.x, e.y);
        const sel = o.selected?.exit === i;
        ctx.strokeStyle = sel ? "#ff9f43" : "#f08a24";
        ctx.fillStyle = sel ? "rgba(255,159,67,0.35)" : "rgba(240,138,36,0.22)";
        ctx.lineWidth = 2;
        ctx.fillRect(sx + 1, sy + 1, ts - 2, ts - 2);
        ctx.strokeRect(sx + 1, sy + 1, ts - 2, ts - 2);
        arrow(ctx, sx + ts / 2, sy + ts / 2, e.facing, ts * 0.9, sel ? "#ff9f43" : "#f08a24", 2.5);
        if (labels) {
            ctx.fillStyle = "#ffd3a1";
            ctx.font = `${Math.max(8, ts / 4)}px ui-sans-serif, system-ui`;
            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            const lx = sx + ts / 2, ly = e.facing === "north" ? sy - ts * 0.55 : sy + ts + 2;
            ctx.fillText(`→ ${e.to}`, lx, ly);
        }
    });

    // spawn
    {
        const { sx, sy } = tileToScreen(v, room, room.spawn.x, room.spawn.y);
        ctx.beginPath();
        ctx.arc(sx + ts / 2, sy + ts / 2, ts * 0.3, 0, Math.PI * 2);
        ctx.fillStyle = o.selected?.spawn ? "rgba(120,200,255,0.5)" : "rgba(80,160,255,0.35)";
        ctx.fill();
        ctx.strokeStyle = "#7cc4ff";
        ctx.lineWidth = 2;
        ctx.stroke();
        arrow(ctx, sx + ts / 2, sy + ts / 2, room.spawn.facing, ts * 0.7, "#7cc4ff", 2);
    }

    // run preview (wall / floor drags)
    if (o.runTiles?.length) {
        ctx.fillStyle = "rgba(255,255,255,0.18)";
        for (const t of o.runTiles) {
            const { sx, sy } = tileToScreen(v, room, t.x, t.y);
            ctx.fillRect(sx, sy, ts, ts);
        }
    }

    // ghost
    if (o.ghost?.length) {
        ctx.globalAlpha = 0.7;
        for (const p of o.ghost) {
            const obj = objs.get(p.object);
            const shape = shapeOf(p, lib);
            if (isWallShape(shape) || isDecorationShape(shape)) drawEdgePiece(ctx, room, v, p, obj, lib, false, false, o.ghostBad ? "#ff5f56" : undefined);
            else drawFootprint(ctx, room, v, p, obj, false, labels, undefined, o.ghostBad ? "#ff5f56" : undefined);
        }
        ctx.globalAlpha = 1;
    }

    // hover
    if (o.hover && o.hover.x >= 0 && o.hover.y >= 0 && o.hover.x < room.size.w && o.hover.y < room.size.h) {
        const { sx, sy } = tileToScreen(v, room, o.hover.x, o.hover.y);
        ctx.strokeStyle = "rgba(255,255,255,0.8)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx + 1, sy + 1, ts - 2, ts - 2);
    }

    // room frame
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(v.panX + 0.5, v.panY + 0.5, room.size.w * ts, room.size.h * ts);

    // other admins' cursors: a coloured tile outline with a small label
    if (o.peers?.length) {
        for (const p of o.peers) {
            if (p.alpha <= 0 || p.x < 0 || p.y < 0 || p.x >= room.size.w || p.y >= room.size.h) continue;
            const { sx, sy } = tileToScreen(v, room, p.x, p.y);
            ctx.globalAlpha = p.alpha;
            ctx.strokeStyle = p.colour;
            ctx.lineWidth = 2;
            ctx.strokeRect(sx + 2, sy + 2, ts - 4, ts - 4);
            const font = `bold ${Math.max(9, Math.min(12, ts / 3))}px ui-sans-serif, system-ui`;
            ctx.font = font;
            ctx.textAlign = "left";
            ctx.textBaseline = "bottom";
            const w = ctx.measureText(p.label).width + 8;
            const lx = sx, ly = sy - 2;
            ctx.fillStyle = p.colour;
            ctx.fillRect(lx, ly - 14, w, 14);
            ctx.fillStyle = "#111";
            ctx.fillText(p.label, lx + 4, ly - 1);
            ctx.globalAlpha = 1;
        }
    }
    ctx.restore();
}

function drawFootprint(ctx: CanvasRenderingContext2D, room: Room, v: View, p: Placement, obj: LibraryObject | undefined, selected: boolean, labels: boolean, problemTiles?: Set<string>, override?: string): void {
    const ts = tileSize(v);
    const lib: Library = { objects: obj ? [obj] : [], floors: [], source: "" };
    const tiles = footprintTiles(p, lib);
    const minX = Math.min(...tiles.map((t) => t.x)), maxX = Math.max(...tiles.map((t) => t.x));
    const minY = Math.min(...tiles.map((t) => t.y)), maxY = Math.max(...tiles.map((t) => t.y));
    const { sx, sy } = tileToScreen(v, room, minX, maxY);
    const w = (maxX - minX + 1) * ts, h = (maxY - minY + 1) * ts;
    const colour = override ?? colourOf(obj);
    // dashed and lighter: the walk passes it (flowers, a placement made walk-through)
    const solid = obj ? !walkableOf({ ...p, lib: obj }) : true;
    ctx.fillStyle = hexAlpha(colour, solid ? 0.55 : 0.3);
    ctx.fillRect(sx + 3, sy + 3, w - 6, h - 6);
    ctx.strokeStyle = selected ? "#ffffff" : colour;
    ctx.lineWidth = selected ? 2.5 : 1.5;
    if (!solid) ctx.setLineDash([4, 3]);
    ctx.strokeRect(sx + 3, sy + 3, w - 6, h - 6);
    ctx.setLineDash([]);
    if (problemTiles && tiles.some((t) => problemTiles.has(tileKey(t.x, t.y)))) {
        ctx.strokeStyle = "#ff5f56";
        ctx.lineWidth = 2;
        ctx.strokeRect(sx + 1, sy + 1, w - 2, h - 2);
    }
    arrow(ctx, sx + w / 2, sy + h / 2 + (labels ? ts * 0.18 : 0), frontOf(p.rot), Math.min(w, h) * 0.45, "rgba(0,0,0,0.65)", 2);
    if (labels) {
        ctx.fillStyle = "#111";
        ctx.font = `bold ${Math.max(8, Math.min(13, ts / 3.2))}px ui-sans-serif, system-ui`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const label = shortName(obj?.name ?? p.object, Math.floor(w / (ts / 3.2) / 0.62));
        ctx.fillText(label, sx + w / 2, sy + h / 2 - ts * 0.16);
    }
}

function drawEdgePiece(ctx: CanvasRenderingContext2D, room: Room, v: View, p: Placement, obj: LibraryObject | undefined, lib: Library, implied: boolean, selected: boolean, override?: string): void {
    const ts = tileSize(v);
    const { sx, sy } = tileToScreen(v, room, p.x, p.y);
    const shape = shapeOf(p, lib);
    const decor = isDecorationShape(shape);
    const edges = decor ? [(["W", "N", "E", "S"] as Edge[])[p.rot & 3]] : wallEdges(p, lib);
    const opening = obj ? OPENING_KEYS.has(obj.key) : false;
    const colour = override ?? (implied ? "rgba(167,173,180,0.45)" : selected ? "#ffffff" : colourOf(obj));
    const thick = decor ? Math.max(3, ts * 0.1) : Math.max(4, ts * (opening ? 0.14 : 0.18));
    const inset = thick / 2 + 1;
    ctx.strokeStyle = colour;
    ctx.lineWidth = thick;
    ctx.lineCap = "butt";
    if (obj && walkableOf({ ...p, lib: obj }) && !decor) ctx.setLineDash([ts * 0.18, ts * 0.12]);
    if (implied) ctx.setLineDash([ts * 0.3, ts * 0.1]);
    for (const e of edges) {
        ctx.beginPath();
        if (e === "W") {
            ctx.moveTo(sx + inset, sy);
            ctx.lineTo(sx + inset, sy + ts);
        } else if (e === "E") {
            ctx.moveTo(sx + ts - inset, sy);
            ctx.lineTo(sx + ts - inset, sy + ts);
        } else if (e === "N") {
            ctx.moveTo(sx, sy + inset);
            ctx.lineTo(sx + ts, sy + inset);
        } else {
            ctx.moveTo(sx, sy + ts - inset);
            ctx.lineTo(sx + ts, sy + ts - inset);
        }
        if (decor) {
            // a short tick centred on the edge, inside the room
            ctx.setLineDash([]);
            ctx.lineWidth = Math.max(3, ts * 0.12);
            const mid = e === "W" || e === "E" ? sy + ts / 2 : sx + ts / 2;
            ctx.beginPath();
            if (e === "W") {
                ctx.moveTo(sx + inset + 2, mid - ts * 0.18);
                ctx.lineTo(sx + inset + 2, mid + ts * 0.18);
            } else if (e === "E") {
                ctx.moveTo(sx + ts - inset - 2, mid - ts * 0.18);
                ctx.lineTo(sx + ts - inset - 2, mid + ts * 0.18);
            } else if (e === "N") {
                ctx.moveTo(mid - ts * 0.18, sy + inset + 2);
                ctx.lineTo(mid + ts * 0.18, sy + inset + 2);
            } else {
                ctx.moveTo(mid - ts * 0.18, sy + ts - inset - 2);
                ctx.lineTo(mid + ts * 0.18, sy + ts - inset - 2);
            }
        }
        ctx.stroke();
        if (obj?.key === "window" && !implied) {
            // window: a lighter core line
            ctx.save();
            ctx.strokeStyle = "rgba(255,255,255,0.75)";
            ctx.lineWidth = Math.max(1, thick * 0.3);
            ctx.setLineDash([]);
            ctx.stroke();
            ctx.restore();
        }
    }
    ctx.setLineDash([]);
    if (selected) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx + 1, sy + 1, ts - 2, ts - 2);
    }
}

function arrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, facing: Facing, len: number, colour: string, width: number): void {
    const d = facing === "north" ? [0, -1] : facing === "south" ? [0, 1] : facing === "east" ? [1, 0] : [-1, 0];
    const x0 = cx - (d[0] * len) / 2, y0 = cy - (d[1] * len) / 2;
    const x1 = cx + (d[0] * len) / 2, y1 = cy + (d[1] * len) / 2;
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    const head = Math.max(4, len * 0.3);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - d[0] * head - d[1] * head * 0.5, y1 - d[1] * head + d[0] * head * 0.5);
    ctx.lineTo(x1 - d[0] * head + d[1] * head * 0.5, y1 - d[1] * head - d[0] * head * 0.5);
    ctx.closePath();
    ctx.fill();
}

function hexAlpha(hex: string, a: number): string {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) return hex;
    return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
}

export function shortName(name: string, maxChars: number): string {
    if (name.length <= maxChars) return name;
    const words = name.split(/\s+/);
    if (words.length > 1) {
        const initials = words.map((w) => w[0]?.toUpperCase() ?? "").join("");
        if (initials.length <= maxChars) return initials;
    }
    return name.slice(0, Math.max(1, maxChars - 1)) + "…";
}
